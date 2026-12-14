import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseFrontmatter, stripComments } from "./frontmatter.js";

/**
 * A skill is a post format: goal, structure, length, hook rules and a checklist.
 * One markdown file per skill. Built-in skills ship with the package; a persona's skills/
 * folder can add new ones or override a built-in one by reusing its name.
 */
const skillMetaSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and dashes"),
  title: z.string().optional(),
  description: z.string().min(1),
  length: z
    .object({ min: z.number().int().min(0).default(0), max: z.number().int().positive().default(3000) })
    .default({ min: 0, max: 3000 }),
  hook: z.string().default(""),
  checklist: z.array(z.string()).default([]),
});

export interface Skill {
  name: string;
  title: string;
  description: string;
  length: { min: number; max: number };
  hook: string;
  checklist: string[];
  /** The structure guide and any extra instructions (markdown body). */
  guide: string;
  source: "builtin" | "persona";
  file: string;
}

export function parseSkill(text: string, file: string, source: Skill["source"]): Skill {
  const { data, body } = parseFrontmatter(text);
  const parsed = skillMetaSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid skill ${file}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(frontmatter)"}: ${i.message}`).join("; ")}`);
  }
  const meta = parsed.data;
  if (meta.length.min > meta.length.max) throw new Error(`Invalid skill ${file}: length.min is greater than length.max`);
  return {
    name: meta.name,
    title: meta.title ?? meta.name,
    description: meta.description,
    length: meta.length,
    hook: meta.hook,
    checklist: meta.checklist,
    guide: stripComments(body),
    source,
    file,
  };
}

function loadDir(dir: string, source: Skill["source"]): Skill[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !f.startsWith("_"))
    .sort()
    .map((f) => parseSkill(readFileSync(join(dir, f), "utf8"), join(dir, f), source));
}

/** Built-in skills first; persona skills with the same name replace them. */
export function loadSkills(builtinDir: string, personaDir?: string): Map<string, Skill> {
  const skills = new Map<string, Skill>();
  for (const skill of loadDir(builtinDir, "builtin")) skills.set(skill.name, skill);
  if (personaDir) for (const skill of loadDir(personaDir, "persona")) skills.set(skill.name, skill);
  return skills;
}

export function getSkill(skills: Map<string, Skill>, name: string): Skill {
  const skill = skills.get(name);
  if (!skill) throw new Error(`Unknown skill "${name}". Available: ${[...skills.keys()].join(", ") || "none"}.`);
  return skill;
}

/** Compact list the brief stage shows the model so it can pick a format. */
export function skillMenu(skills: Map<string, Skill>): string {
  return [...skills.values()].map((s) => `- ${s.name}: ${s.description}`).join("\n");
}
