import type { Stage } from "../core/config.js";
import type { Language, Persona } from "../core/persona.js";
import { addHistory, type Draft, type DraftStore } from "../drafts/store.js";
import { addUsage, ZERO_USAGE, type Usage } from "../llm/types.js";
import { briefStage, editStage, factCheckStage, planStage, researchStage, writeStage, type StageDeps, type StageResult } from "./stages.js";
import type { Brief, Plan, Research } from "./types.js";

/**
 * The orchestrator: topic -> brief -> research -> plan -> write -> fact-check -> edit -> saved draft.
 * It never publishes. Publishing is a separate, explicit step after a human review.
 */
export interface PipelineDeps extends StageDeps {
  store: DraftStore;
  /** Asks the author the brief's clarifying questions. Return null to skip them. */
  ask?(questions: string[]): Promise<string[] | null>;
  onStage?(stage: Stage, status: "start" | "done", detail?: string): void;
  now?(): Date;
}

export interface PipelineInput {
  topic: string;
  skill?: string;
  angle?: string;
  languages?: Language[];
}

export function languagesFor(persona: Persona, override?: Language[]): Language[] {
  if (override?.length) return [...new Set(override)];
  const lang = persona.style.meta.language;
  return lang === "both" ? ["en", "ru"] : [lang];
}

class Tracker {
  usage: Usage = ZERO_USAGE;
  models: Record<string, string> = {};
  constructor(private readonly deps: PipelineDeps) {}

  async run<T>(stage: Stage, work: () => Promise<StageResult<T>>, detail?: (value: T) => string): Promise<T> {
    this.deps.onStage?.(stage, "start");
    const result = await work();
    this.usage = addUsage(this.usage, result.usage);
    this.models[stage] = result.model;
    this.deps.onStage?.(stage, "done", detail?.(result.value));
    return result.value;
  }
}

async function compose(
  deps: PipelineDeps,
  track: Tracker,
  brief: Brief,
  research: Research,
  language: Language,
  plan?: Plan,
  revision?: { post: string; instruction: string },
) {
  const finalPlan = plan ?? (await track.run("plan", () => planStage(deps, brief, research, language), (p) => `${p.points.length} points`));
  const written = await track.run(
    "write",
    () => writeStage(deps, { brief, research, plan: finalPlan, language, ...(revision ? { revision } : {}) }),
    (p) => `${[...p].length} characters`,
  );
  const factCheck = await track.run(
    "factcheck",
    () => factCheckStage(deps, written, research, brief),
    (f) => `${f.claims.length} claims, ${f.claims.filter((c) => c.status === "unsupported" || c.status === "contradicted").length} unverified`,
  );
  const edited = await track.run(
    "edit",
    () => editStage(deps, factCheck.post, brief, factCheck, research, language),
    (e) => `${e.checks.filter((c) => !c.ok).length} checks not passed`,
  );
  return { plan: finalPlan, factCheck, post: edited.post, checks: edited.checks };
}

export async function createDrafts(deps: PipelineDeps, input: PipelineInput): Promise<Draft[]> {
  const track = new Tracker(deps);
  const now = deps.now?.() ?? new Date();
  const briefInput = { topic: input.topic, ...(input.skill ? { skill: input.skill } : {}), ...(input.angle ? { angle: input.angle } : {}) };

  let brief = await track.run("brief", () => briefStage(deps, briefInput), (b) => `format: ${b.skill}`);
  if (brief.questions.length && deps.ask) {
    const answers = await deps.ask(brief.questions);
    if (answers) {
      const qa = brief.questions.map((question, i) => ({ question, answer: answers[i] ?? "" })).filter((a) => a.answer.trim());
      if (qa.length) brief = await track.run("brief", () => briefStage(deps, { ...briefInput, answers: qa }), (b) => `format: ${b.skill}`);
    }
  }

  const research = await track.run("research", () => researchStage(deps, brief), (r) => `${r.sources.length} sources, ${r.findings.length} findings`);

  const languages = languagesFor(deps.persona, input.languages);
  const drafts: Draft[] = [];
  for (const language of languages) {
    const usageBefore = track.usage;
    const result = await compose(deps, track, brief, research, language);
    const id = deps.store.newId(input.topic, language, languages.length > 1, now);
    const draft: Draft = {
      id,
      persona: deps.persona.name,
      channel: deps.channel.name,
      language,
      topic: input.topic,
      status: "draft",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      brief,
      research,
      plan: result.plan,
      post: result.post,
      factCheck: result.factCheck,
      checks: result.checks,
      // brief + research are shared between languages and counted on the first draft only
      usage: drafts.length === 0 ? track.usage : { inputTokens: track.usage.inputTokens - usageBefore.inputTokens, outputTokens: track.usage.outputTokens - usageBefore.outputTokens },
      models: { ...track.models },
      history: [],
    };
    addHistory(draft, "created", `skill ${brief.skill}`, now);
    deps.store.save(draft);
    drafts.push(draft);
  }
  return drafts;
}

function applyResult(draft: Draft, result: Awaited<ReturnType<typeof compose>>, track: Tracker): void {
  draft.plan = result.plan;
  draft.post = result.post;
  draft.factCheck = result.factCheck;
  draft.checks = result.checks;
  draft.usage = addUsage(draft.usage, track.usage);
  draft.models = { ...draft.models, ...track.models };
  draft.status = "draft";
}

/** "Make it shorter", "add a Redis example": rewrite, then fact-check and edit again. */
export async function reviseDraft(deps: PipelineDeps, draft: Draft, instruction: string): Promise<Draft> {
  const track = new Tracker(deps);
  const result = await compose(deps, track, draft.brief, draft.research, draft.language, draft.plan, { post: draft.post, instruction });
  applyResult(draft, result, track);
  addHistory(draft, "revised", instruction, deps.now?.());
  deps.store.save(draft);
  return draft;
}

/** A fresh plan and text from the same brief and research. */
export async function regenerateDraft(deps: PipelineDeps, draft: Draft): Promise<Draft> {
  const track = new Tracker(deps);
  const result = await compose(deps, track, draft.brief, draft.research, draft.language);
  applyResult(draft, result, track);
  addHistory(draft, "regenerated", undefined, deps.now?.());
  deps.store.save(draft);
  return draft;
}
