import type { Channel } from "../core/channels.js";
import type { Stage } from "../core/config.js";
import { pickExamples, type Language, type Persona } from "../core/persona.js";
import { getSkill, skillMenu, type Skill } from "../core/skills.js";
import { tierOf } from "../core/sources.js";
import { parseWithRetry, runAgentLoop, type AgentTool, type LoopEvent } from "../harness/loop.js";
import { extractTag, parseJsonAnswer } from "../llm/parse.js";
import { addUsage, type LlmClient, type Usage } from "../llm/types.js";
import { failures, runChecks } from "./checks.js";
import * as prompts from "./prompts.js";
import {
  briefSchema,
  factCheckSchema,
  planSchema,
  researchSchema,
  type Brief,
  type CheckResult,
  type FactCheck,
  type Plan,
  type Research,
  type ResearchSource,
} from "./types.js";

/**
 * The pipeline stages. Each one is a plain function:
 *   build prompts from the user's files -> run the agent loop (with or without tools) -> parse and validate.
 * No stage knows about the CLI, files on disk or LinkedIn. That keeps them reusable from a server (v2).
 */
export interface StageDeps {
  persona: Persona;
  channel: Channel;
  skills: Map<string, Skill>;
  llm(stage: Stage): LlmClient;
  tools(stage: Stage): Promise<AgentTool[]>;
  maxSteps(stage: Stage): number;
  onEvent?(stage: Stage, event: LoopEvent): void;
  signal?: AbortSignal;
}

export interface StageResult<T> {
  value: T;
  usage: Usage;
  model: string;
}

async function runStage<T>(
  deps: StageDeps,
  stage: Stage,
  built: { system: string; prompt: string },
  parse: (text: string) => T,
  withTools: boolean,
): Promise<StageResult<T>> {
  const llm = deps.llm(stage);
  const tools = withTools ? await deps.tools(stage) : [];
  const loop = await runAgentLoop({
    llm,
    system: built.system,
    prompt: built.prompt,
    tools,
    maxSteps: withTools ? deps.maxSteps(stage) : 1,
    ...(deps.onEvent ? { onEvent: (e: LoopEvent) => deps.onEvent!(stage, e) } : {}),
    ...(deps.signal ? { abortSignal: deps.signal } : {}),
  });
  const parsed = await parseWithRetry(loop, { llm, system: built.system, tools, ...(deps.signal ? { abortSignal: deps.signal } : {}) }, parse);
  return { value: parsed.value, usage: addUsage(loop.usage, parsed.usage), model: llm.id };
}

// 1. Brief ----------------------------------------------------------------

export interface BriefInput {
  topic: string;
  skill?: string;
  angle?: string;
  answers?: Array<{ question: string; answer: string }>;
}

export async function briefStage(deps: StageDeps, input: BriefInput): Promise<StageResult<Brief>> {
  if (input.skill) getSkill(deps.skills, input.skill); // fail fast on a typo
  const built = prompts.briefPrompts(deps.persona, {
    topic: input.topic,
    skillMenu: skillMenu(deps.skills),
    ...(input.skill ? { forcedSkill: input.skill } : {}),
    ...(input.angle ? { angle: input.angle } : {}),
    ...(input.answers ? { answers: input.answers } : {}),
  });
  const result = await runStage(deps, "brief", built, (t) => parseJsonAnswer(t, briefSchema), false);
  const brief = result.value;
  // The author's explicit choice wins; an unknown suggestion falls back to a safe default.
  if (input.skill) brief.skill = input.skill;
  else if (!deps.skills.has(brief.skill)) brief.skill = deps.skills.has("how-to") ? "how-to" : [...deps.skills.keys()][0]!;
  if (input.answers?.length) brief.questions = [];
  return result;
}

// 2. Research -------------------------------------------------------------

export function normalizeResearch(raw: ReturnType<typeof researchSchema.parse>, persona: Persona): Research {
  const sources: ResearchSource[] = [];
  for (const s of raw.sources) {
    const tier = tierOf(s.url, persona.sources);
    if (tier === null) continue; // avoided domain: drop
    if (sources.some((x) => x.id === s.id || x.url === s.url)) continue;
    sources.push({ ...s, tier });
  }
  const ids = new Set(sources.map((s) => s.id));
  const findings = raw.findings.map((f) => ({ ...f, sourceIds: f.sourceIds.filter((id) => ids.has(id)) }));
  return {
    summary: raw.summary,
    sources,
    findings: findings.filter((f) => f.sourceIds.length > 0),
    gaps: [...raw.gaps, ...findings.filter((f) => f.sourceIds.length === 0).map((f) => `${f.claim} (no usable source)`)],
  };
}

export async function researchStage(deps: StageDeps, brief: Brief): Promise<StageResult<Research>> {
  const skill = getSkill(deps.skills, brief.skill);
  const built = prompts.researchPrompts(deps.persona, brief, skill);
  const result = await runStage(deps, "research", built, (t) => parseJsonAnswer(t, researchSchema), true);
  return { ...result, value: normalizeResearch(result.value, deps.persona) };
}

// 3. Plan -----------------------------------------------------------------

export async function planStage(deps: StageDeps, brief: Brief, research: Research, language: Language): Promise<StageResult<Plan>> {
  const skill = getSkill(deps.skills, brief.skill);
  const built = prompts.planPrompts(deps.persona, brief, research, skill, deps.channel, language);
  return runStage(deps, "plan", built, (t) => parseJsonAnswer(t, planSchema), false);
}

// 4. Write ----------------------------------------------------------------

export async function writeStage(
  deps: StageDeps,
  input: { brief: Brief; research: Research; plan: Plan; language: Language; revision?: { post: string; instruction: string } },
): Promise<StageResult<string>> {
  const skill = getSkill(deps.skills, input.brief.skill);
  const examples = pickExamples(deps.persona.examples, `${input.brief.topic} ${input.brief.angle}`, input.language);
  const built = prompts.writePrompts(deps.persona, skill, deps.channel, input.language, {
    brief: input.brief,
    research: input.research,
    plan: input.plan,
    examples,
    ...(input.revision ? { revision: input.revision } : {}),
  });
  return runStage(deps, "write", built, (t) => extractTag(t, "post"), false);
}

// 5. Fact-check -----------------------------------------------------------

export async function factCheckStage(deps: StageDeps, post: string, research: Research, brief: Brief): Promise<StageResult<FactCheck>> {
  const built = prompts.factCheckPrompts(deps.persona, post, research, brief);
  return runStage(deps, "factcheck", built, (t) => parseJsonAnswer(t, factCheckSchema), true);
}

// 6. Edit -----------------------------------------------------------------

export interface EditOutput {
  post: string;
  checks: CheckResult[];
}

export async function editStage(deps: StageDeps, post: string, brief: Brief, factCheck: FactCheck, research: Research, language: Language): Promise<StageResult<EditOutput>> {
  const skill = getSkill(deps.skills, brief.skill);
  const checkOptions = { channel: deps.channel, skill, style: deps.persona.style.meta, claims: factCheck.claims, sourceCount: research.sources.length };
  const before = failures(runChecks(post, checkOptions)).map((c) => c.message);
  const built = prompts.editPrompts(deps.persona, skill, deps.channel, language, post, before, factCheck.claims);
  const result = await runStage(deps, "edit", built, (t) => extractTag(t, "post"), false);
  return { ...result, value: { post: result.value, checks: runChecks(result.value, checkOptions) } };
}
