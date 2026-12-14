import { parse as parseYaml } from "yaml";

export interface Frontmatter<T = Record<string, unknown>> {
  data: T;
  body: string;
}

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Splits a markdown file into YAML frontmatter and body.
 * A file without frontmatter yields empty data and the whole text as body.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const source = text.replace(/^\uFEFF/, "");
  const match = FENCE.exec(source);
  if (!match) return { data: {}, body: source.trim() };
  const raw = parseYaml(match[1] ?? "") as unknown;
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { data, body: source.slice(match[0].length).trim() };
}

/** Removes <!-- comments --> (template hints for humans) before text goes into a prompt. */
export function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim();
}
