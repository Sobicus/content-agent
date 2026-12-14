import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Language } from "../core/persona.js";
import type { Usage } from "../llm/types.js";
import type { Brief, CheckResult, FactCheck, Plan, Research } from "../pipeline/types.js";

export const DRAFT_STATUSES = ["draft", "approved", "published", "postponed", "rejected"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export interface HistoryEntry {
  at: string;
  action: string;
  note?: string;
}

export interface Draft {
  id: string;
  persona: string;
  channel: string;
  language: Language;
  topic: string;
  status: DraftStatus;
  createdAt: string;
  updatedAt: string;
  brief: Brief;
  research: Research;
  plan: Plan;
  post: string;
  factCheck: FactCheck;
  checks: CheckResult[];
  usage: Usage;
  models: Record<string, string>;
  history: HistoryEntry[];
  published?: { at: string; dryRun: boolean; response: string; urn?: string };
}

export function slugify(text: string, max = 40): string {
  const slug = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return slug || "post";
}

function stamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

/** Human-readable report next to draft.json: what the reviewer reads. */
export function renderReport(draft: Draft): string {
  const sources = draft.research.sources.map((s) => `- [${s.id}] (tier ${s.tier}) ${s.title || s.url}\n  ${s.url}`).join("\n") || "- (none)";
  const claims =
    draft.factCheck.claims
      .map((c) => `- **${c.status}** ${c.claim}${c.sourceIds.length ? ` [${c.sourceIds.join(", ")}]` : ""}${c.note ? `\n  ${c.note}` : ""}`)
      .join("\n") || "- (no claims)";
  const checks = draft.checks.map((c) => `- ${c.ok ? "ok" : c.severity === "error" ? "FAIL" : "warn"} \`${c.id}\` ${c.message}`).join("\n");
  return [
    `# ${draft.topic}`,
    `id: ${draft.id} | status: ${draft.status} | skill: ${draft.brief.skill} | channel: ${draft.channel} | language: ${draft.language}`,
    draft.brief.offTopicWarning ? `\n> Off-topic warning: ${draft.brief.offTopicWarning}` : "",
    `\n## Post (${[...draft.post].length} characters)\n\n${draft.post}`,
    `\n## Fact-check\n\n${claims}`,
    draft.factCheck.changes.length ? `\nChanges made by the fact-check:\n${draft.factCheck.changes.map((c) => `- ${c}`).join("\n")}` : "",
    `\n## Sources\n\n${sources}`,
    draft.research.gaps.length ? `\n## Not confirmed\n\n${draft.research.gaps.map((g) => `- ${g}`).join("\n")}` : "",
    `\n## Checks\n\n${checks}`,
    `\n## Cost\n\nmodels: ${Object.entries(draft.models).map(([k, v]) => `${k}=${v}`).join(", ")}\ntokens: ${draft.usage.inputTokens} in / ${draft.usage.outputTokens} out`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Drafts live in personas/<name>/drafts/<id>/ as draft.json (the state), post.md (the text)
 * and report.md (post + fact-check + sources + checks, for reading).
 */
export class DraftStore {
  constructor(private readonly dir: string) {}

  newId(topic: string, language: Language, suffixLanguage: boolean, now = new Date()): string {
    const base = `${stamp(now)}-${slugify(topic)}${suffixLanguage ? `-${language}` : ""}`;
    let id = base;
    for (let n = 2; existsSync(join(this.dir, id)); n++) id = `${base}-${n}`;
    return id;
  }

  save(draft: Draft): void {
    const folder = join(this.dir, draft.id);
    mkdirSync(folder, { recursive: true });
    const tmp = join(folder, "draft.json.tmp");
    writeFileSync(tmp, `${JSON.stringify(draft, null, 2)}\n`);
    renameSync(tmp, join(folder, "draft.json"));
    writeFileSync(join(folder, "post.md"), `${draft.post}\n`);
    writeFileSync(join(folder, "report.md"), `${renderReport(draft)}\n`);
  }

  load(id: string): Draft {
    const file = join(this.dir, id, "draft.json");
    if (!/^[\p{L}\p{N}._-]+$/u.test(id) || !existsSync(file)) throw new Error(`Draft "${id}" not found in ${this.dir}. Run \`content-agent list\`.`);
    return JSON.parse(readFileSync(file, "utf8")) as Draft;
  }

  /** Accepts a full id or a unique prefix/suffix fragment, like "redis" or "20261214-0930". */
  resolve(fragment: string): Draft {
    const ids = this.ids();
    if (ids.includes(fragment)) return this.load(fragment);
    const matches = ids.filter((id) => id.includes(fragment));
    if (matches.length === 1) return this.load(matches[0]!);
    if (matches.length > 1) throw new Error(`"${fragment}" matches several drafts: ${matches.join(", ")}`);
    throw new Error(`No draft matches "${fragment}". Run \`content-agent list\`.`);
  }

  ids(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(this.dir, d.name, "draft.json")))
      .map((d) => d.name)
      .sort();
  }

  list(): Draft[] {
    return this.ids().map((id) => this.load(id));
  }

  path(id: string): string {
    return join(this.dir, id);
  }
}

export function addHistory(draft: Draft, action: string, note?: string, now = new Date()): void {
  draft.history.push({ at: now.toISOString(), action, ...(note ? { note } : {}) });
  draft.updatedAt = now.toISOString();
}
