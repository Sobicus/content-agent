import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseFrontmatter } from "../core/frontmatter.js";
import { styleMetaSchema, type Persona } from "../core/persona.js";
import { runAgentLoop } from "../harness/loop.js";
import { extractTag } from "../llm/parse.js";
import type { LlmClient, Usage } from "../llm/types.js";
import { styleLearnPrompts } from "../pipeline/prompts.js";

export interface StyleLearnResult {
  file: string;
  backup?: string;
  examples: number;
  usage: Usage;
}

/**
 * Reads the persona's own posts and writes style.md (the old one is backed up first).
 * The result is a draft for the author to edit, not a final truth.
 */
export async function learnStyle(llm: LlmClient, persona: Persona, now = new Date()): Promise<StyleLearnResult> {
  const own = persona.examples.filter((e) => e.kind === "own");
  if (own.length < 2) {
    throw new Error(`Need at least 2 of your own posts in ${persona.paths.examples} (found ${own.length}). See examples/_README.md.`);
  }
  const current = existsSync(persona.paths.style) ? readFileSync(persona.paths.style, "utf8") : "";
  const built = styleLearnPrompts(persona.profile, own.slice(0, 30), current);
  const loop = await runAgentLoop({ llm, system: built.system, prompt: built.prompt, maxSteps: 1 });
  const style = extractTag(loop.text, "style");

  const parsed = styleMetaSchema.safeParse(parseFrontmatter(style).data);
  if (!parsed.success) throw new Error(`The generated style.md has invalid frontmatter: ${parsed.error.issues.map((i) => i.message).join("; ")}`);

  let backup: string | undefined;
  if (current) {
    backup = `${persona.paths.style.replace(/\.md$/, "")}.backup-${now.toISOString().replace(/[:.]/g, "-")}.md`;
    copyFileSync(persona.paths.style, backup);
  }
  writeFileSync(persona.paths.style, `${style.trim()}\n`);
  return { file: persona.paths.style, ...(backup ? { backup } : {}), examples: own.length, usage: loop.usage };
}
