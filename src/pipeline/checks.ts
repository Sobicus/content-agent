import type { Channel } from "../core/channels.js";
import type { StyleMeta } from "../core/persona.js";
import type { Skill } from "../core/skills.js";
import type { CheckResult, ClaimCheck } from "./types.js";

/**
 * Deterministic checks: no model involved, same answer every time.
 * The edit stage sees the failures and fixes them; evals use the same checks.
 */

/** Phrases that make a post read as machine-written. Persona style.md can add more. */
export const AI_CLICHES = [
  "delve",
  "in today's fast-paced",
  "in today's digital",
  "ever-evolving landscape",
  "game-changer",
  "game changer",
  "unlock the power",
  "unleash",
  "revolutionize",
  "seamlessly",
  "embark on",
  "navigate the complexities",
  "it's important to note",
  "it is important to note",
  "in conclusion",
  "tapestry",
  "elevate your",
  "supercharge",
  "let's dive in",
  "dive deep into",
  "в современном мире",
  "давайте разберёмся",
  "давайте разберемся",
  "в заключение",
  "играет ключевую роль",
  "не секрет, что",
  "погрузимся в",
  "в эпоху цифровизации",
];

export interface CheckOptions {
  channel: Channel;
  skill: Skill;
  style: StyleMeta;
  claims?: ClaimCheck[];
  sourceCount?: number;
}

const HASHTAG = /(^|\s)#[\p{L}\p{N}_]+/gu;

export function countHashtags(post: string): number {
  return [...post.matchAll(HASHTAG)].length;
}

export function firstLine(post: string): string {
  return post.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
}

export function findBannedPhrases(post: string, extra: string[] = []): string[] {
  const text = post.toLowerCase();
  return [...new Set([...AI_CLICHES, ...extra].map((p) => p.toLowerCase()))].filter((p) => p && text.includes(p));
}

export function runChecks(post: string, options: CheckOptions): CheckResult[] {
  const { channel, skill, style } = options;
  const length = [...post].length;
  const results: CheckResult[] = [];
  const add = (id: string, ok: boolean, severity: CheckResult["severity"], message: string) => results.push({ id, ok, severity, message });

  add("length.channel", length <= channel.maxLength, "error", `${length}/${channel.maxLength} characters (channel limit)`);
  add(
    "length.skill",
    length >= skill.length.min && length <= skill.length.max,
    "warning",
    `${length} characters; ${skill.name} expects ${skill.length.min}-${skill.length.max}`,
  );

  const hook = firstLine(post);
  add("hook.present", hook.length > 0, "error", hook ? "First line present" : "Post is empty");
  add("hook.short", hook.length <= 200, "warning", `First line is ${hook.length} characters (keep it under 200 so it shows before "see more")`);
  add(
    "hook.no-generic-question",
    !/^(have you ever|did you know|ever wondered|а вы знали|вы когда-нибудь)/i.test(hook),
    "warning",
    "Hook does not open with a generic question",
  );

  const banned = findBannedPhrases(post, style.bannedPhrases);
  add("style.banned", banned.length === 0, "error", banned.length ? `Banned or cliché phrases: ${banned.join(", ")}` : "No banned phrases");

  const markdown = /\*\*[^*]+\*\*|^#{1,6}\s|^```|\[[^\]]+\]\(https?:/m.test(post);
  add("format.plain-text", !markdown, "warning", markdown ? "Markdown found (bold, headings, code fences or [links](..)); LinkedIn shows it as raw text" : "Plain text");

  const tags = countHashtags(post);
  add(
    "format.hashtags",
    tags >= style.hashtags.min && tags <= style.hashtags.max,
    "warning",
    `${tags} hashtags; style expects ${style.hashtags.min}-${style.hashtags.max}`,
  );

  if (options.claims) {
    const bad = options.claims.filter((c) => c.status === "unsupported" || c.status === "contradicted");
    add(
      "facts.verified",
      bad.length === 0,
      "error",
      bad.length ? `Unverified claims left in the post: ${bad.map((c) => `"${c.claim}"`).join("; ")}` : "Every technical claim is supported, opinion or personal",
    );
    const technical = options.claims.filter((c) => c.status === "supported" || c.status === "partly");
    add("facts.sourced", technical.length === 0 || (options.sourceCount ?? 0) > 0, "warning", `${options.sourceCount ?? 0} sources`);
  }

  return results;
}

export function failures(results: CheckResult[]): CheckResult[] {
  return results.filter((r) => !r.ok);
}

export function hasErrors(results: CheckResult[]): boolean {
  return results.some((r) => !r.ok && r.severity === "error");
}
