import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DraftStore, type Draft } from "../drafts/store.js";
import { addUsage, ZERO_USAGE, type Usage } from "../llm/types.js";
import { createDrafts, type PipelineDeps } from "../pipeline/run.js";

/**
 * Eval = run the real pipeline on a fixed set of topics and score the drafts with deterministic checks.
 * It answers "did my prompt or model change make posts better or worse?" with numbers, not vibes.
 * It costs real tokens. Drafts go to <home>/evals/<run>/, never to the persona's drafts.
 */
export const evalTopicSchema = z.object({
  topic: z.string().min(3),
  skill: z.string().optional(),
  angle: z.string().optional(),
});
export type EvalTopic = z.infer<typeof evalTopicSchema>;

export function loadEvalTopics(file: string): EvalTopic[] {
  if (!existsSync(file)) throw new Error(`Eval topics file not found: ${file}`);
  return z.array(evalTopicSchema).min(1).parse(JSON.parse(readFileSync(file, "utf8")));
}

export interface EvalScore {
  topic: string;
  draftId?: string;
  error?: string;
  passed: boolean;
  /** check id -> passed */
  checks: Record<string, boolean>;
  trustedSources: number;
  length: number;
  usage: Usage;
}

export function scoreDraft(topic: string, draft: Draft): EvalScore {
  const checks: Record<string, boolean> = {};
  for (const c of draft.checks) checks[c.id] = c.ok;
  const trustedSources = draft.research.sources.filter((s) => s.tier <= 2).length;
  checks["sources.trusted"] = trustedSources > 0;
  const blocking = draft.checks.some((c) => !c.ok && c.severity === "error");
  return {
    topic,
    draftId: draft.id,
    passed: !blocking && checks["sources.trusted"],
    checks,
    trustedSources,
    length: [...draft.post].length,
    usage: draft.usage,
  };
}

export interface EvalReport {
  startedAt: string;
  scores: EvalScore[];
  passRate: number;
  checkPassRate: Record<string, number>;
  usage: Usage;
  file: string;
}

export async function runEvals(
  deps: Omit<PipelineDeps, "store" | "ask">,
  topics: EvalTopic[],
  outDir: string,
  onTopic?: (index: number, topic: EvalTopic, score: EvalScore) => void,
  now = new Date(),
): Promise<EvalReport> {
  const runDir = join(outDir, now.toISOString().replace(/[:.]/g, "-"));
  mkdirSync(runDir, { recursive: true });
  const store = new DraftStore(join(runDir, "drafts"));
  const scores: EvalScore[] = [];

  for (const [index, topic] of topics.entries()) {
    let score: EvalScore;
    try {
      const [draft] = await createDrafts(
        { ...deps, store },
        { topic: topic.topic, ...(topic.skill ? { skill: topic.skill } : {}), ...(topic.angle ? { angle: topic.angle } : {}), languages: ["en"] },
      );
      score = scoreDraft(topic.topic, draft!);
    } catch (error) {
      score = { topic: topic.topic, error: (error as Error).message, passed: false, checks: {}, trustedSources: 0, length: 0, usage: ZERO_USAGE };
    }
    scores.push(score);
    onTopic?.(index, topic, score);
  }

  const checkIds = [...new Set(scores.flatMap((s) => Object.keys(s.checks)))].sort();
  const checkPassRate: Record<string, number> = {};
  for (const id of checkIds) {
    const relevant = scores.filter((s) => id in s.checks);
    checkPassRate[id] = relevant.filter((s) => s.checks[id]).length / relevant.length;
  }
  const report: EvalReport = {
    startedAt: now.toISOString(),
    scores,
    passRate: scores.filter((s) => s.passed).length / scores.length,
    checkPassRate,
    usage: scores.reduce((u, s) => addUsage(u, s.usage), ZERO_USAGE),
    file: join(runDir, "report.json"),
  };
  writeFileSync(report.file, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
