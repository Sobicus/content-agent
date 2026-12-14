import { createInterface, type Interface } from "node:readline/promises";
import type { Draft } from "../drafts/store.js";
import { hasErrors } from "../pipeline/checks.js";
import type { ReviewDecision, ReviewGateway } from "./review.js";

const RULE = "─".repeat(60);

const STATUS_MARK: Record<string, string> = {
  supported: "✔",
  partly: "~",
  opinion: "•",
  personal: "•",
  unsupported: "✘",
  contradicted: "✘",
};

export function formatDraft(draft: Draft): string {
  const lines: string[] = [];
  lines.push(RULE, `${draft.topic}`, `id ${draft.id} · ${draft.brief.skill} · ${draft.channel} · ${draft.language} · ${draft.status}`);
  if (draft.brief.offTopicWarning) lines.push(`! Off-topic: ${draft.brief.offTopicWarning}`);
  lines.push(RULE, draft.post, RULE, `${[...draft.post].length} characters`);

  lines.push("", "Fact-check:");
  for (const c of draft.factCheck.claims) {
    lines.push(`  ${STATUS_MARK[c.status] ?? "?"} [${c.status}] ${c.claim}${c.sourceIds.length ? ` (${c.sourceIds.join(", ")})` : ""}${c.note ? ` - ${c.note}` : ""}`);
  }
  if (!draft.factCheck.claims.length) lines.push("  (no technical claims)");

  lines.push("", "Sources:");
  for (const s of draft.research.sources) lines.push(`  [${s.id}] tier ${s.tier} · ${s.title || s.url}\n        ${s.url}`);
  if (!draft.research.sources.length) lines.push("  (none)");

  const failed = draft.checks.filter((c) => !c.ok);
  lines.push("", failed.length ? "Checks:" : "Checks: all passed");
  for (const c of failed) lines.push(`  ${c.severity === "error" ? "✘" : "!"} ${c.message}`);
  lines.push("", `Tokens: ${draft.usage.inputTokens} in / ${draft.usage.outputTokens} out`);
  return lines.join("\n");
}

/** Terminal implementation of the review gateway. */
export class CliGateway implements ReviewGateway {
  private readonly rl: Interface;

  constructor(
    input: NodeJS.ReadableStream = process.stdin,
    private readonly output: NodeJS.WritableStream = process.stdout,
  ) {
    this.rl = createInterface({ input, output, terminal: false });
  }

  info(message: string): void {
    this.output.write(`${message}\n`);
  }

  async ask(question: string): Promise<string> {
    return (await this.rl.question(question)).trim();
  }

  async present(draft: Draft): Promise<void> {
    this.info(formatDraft(draft));
  }

  async decide(draft: Draft): Promise<ReviewDecision> {
    for (;;) {
      const answer = (
        await this.ask(
          "\n[p] publish  [c] publish to connections only  [d] dry run\n[r] revise  [g] new version  [l] later  [x] reject  [q] quit\n> ",
        )
      ).toLowerCase();
      const key = answer.slice(0, 1);
      if (key === "p" || key === "c" || key === "d") {
        const decision: ReviewDecision = {
          action: "publish",
          dryRun: key === "d",
          ...(key === "c" ? { visibility: "CONNECTIONS" as const } : {}),
        };
        if (hasErrors(draft.checks)) {
          const force = await this.ask("Blocking checks failed (marked ✘ above). Publish anyway? [y/N] ");
          if (!/^y(es)?$/i.test(force)) continue;
          return { ...decision, force: true };
        }
        return decision;
      }
      if (key === "r") {
        const instruction = answer.length > 1 && answer[1] === " " ? answer.slice(2) : await this.ask("What should change? ");
        if (instruction) return { action: "revise", instruction };
        continue;
      }
      if (key === "g") return { action: "regenerate" };
      if (key === "l") return { action: "postpone" };
      if (key === "x") return { action: "reject" };
      if (key === "q" || answer === "") return { action: "quit" };
      this.info("Unknown choice.");
    }
  }

  async confirmPublish(draft: Draft, decision: Extract<ReviewDecision, { action: "publish" }>): Promise<boolean> {
    if (decision.dryRun) return /^y(es)?$/i.test(await this.ask("Run a dry run (nothing goes live)? [y/N] "));
    const where = decision.visibility === "CONNECTIONS" ? "your connections" : "everyone (PUBLIC)";
    const answer = await this.ask(`This posts to ${draft.channel} for ${where} under your name.\nType "publish" to confirm: `);
    return answer.toLowerCase() === "publish";
  }

  /** Clarifying questions from the brief stage. Empty answers skip a question; "skip" skips all. */
  async answerQuestions(questions: string[]): Promise<string[] | null> {
    this.info("\nA few questions to make the post better (Enter to skip one, \"skip\" to skip all):");
    const answers: string[] = [];
    for (const q of questions) {
      const a = await this.ask(`? ${q}\n> `);
      if (a.toLowerCase() === "skip") return null;
      answers.push(a);
    }
    return answers;
  }

  close(): void {
    this.rl.close();
  }
}
