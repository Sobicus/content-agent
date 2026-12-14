import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { parseFrontmatter, stripComments } from "./frontmatter.js";
import { personaPaths, type PersonaPaths } from "./home.js";
import { parseSources, type SourcePolicy } from "./sources.js";

export const LANGUAGES = ["en", "ru"] as const;
export type Language = (typeof LANGUAGES)[number];

export const styleMetaSchema = z.object({
  language: z.enum(["en", "ru", "both"]).default("en"),
  bannedPhrases: z.array(z.string()).default([]),
  hashtags: z.object({ min: z.number().int().min(0).default(0), max: z.number().int().min(0).default(5) }).default({ min: 0, max: 5 }),
  emoji: z.enum(["none", "few", "many"]).default("few"),
  defaultChannel: z.string().default("linkedin"),
});
export type StyleMeta = z.infer<typeof styleMetaSchema>;

const exampleMetaSchema = z.object({
  title: z.string().optional(),
  kind: z.enum(["own", "inspiration"]).default("own"),
  best: z.boolean().default(false),
  language: z.enum(LANGUAGES).optional(),
  tags: z.array(z.string()).default([]),
});

export interface Example {
  file: string;
  title: string;
  kind: "own" | "inspiration";
  best: boolean;
  language?: Language;
  tags: string[];
  text: string;
}

export interface Persona {
  name: string;
  paths: PersonaPaths;
  profile: string;
  style: { meta: StyleMeta; text: string };
  sources: SourcePolicy;
  examples: Example[];
}

function readIfExists(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

export function loadExamples(dir: string): Example[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(md|txt)$/i.test(f) && !f.startsWith("_"))
    .sort()
    .map((f) => {
      const { data, body } = parseFrontmatter(readFileSync(join(dir, f), "utf8"));
      const meta = exampleMetaSchema.parse(data);
      return {
        file: f,
        title: meta.title ?? basename(f).replace(/\.(md|txt)$/i, ""),
        kind: meta.kind,
        best: meta.best,
        ...(meta.language ? { language: meta.language } : {}),
        tags: meta.tags,
        text: body,
      } satisfies Example;
    })
    .filter((e) => e.text.length > 0);
}

export function loadPersona(home: string, name: string): Persona {
  const paths = personaPaths(home, name);
  if (!existsSync(paths.root)) {
    throw new Error(`Persona "${name}" not found at ${paths.root}. Run \`content-agent init --persona ${name}\` first.`);
  }
  const styleFile = parseFrontmatter(readIfExists(paths.style));
  const parsedStyle = styleMetaSchema.safeParse(styleFile.data);
  if (!parsedStyle.success) {
    throw new Error(`Invalid frontmatter in ${paths.style}: ${parsedStyle.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return {
    name,
    paths,
    profile: stripComments(parseFrontmatter(readIfExists(paths.profile)).body),
    style: { meta: parsedStyle.data, text: stripComments(styleFile.body) },
    sources: parseSources(stripComments(readIfExists(paths.sources))),
    examples: loadExamples(paths.examples),
  };
}

export function listPersonas(personasDir: string): string[] {
  if (!existsSync(personasDir)) return [];
  return readdirSync(personasDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}#+.-]{3,}/gu) ?? []);
}

/**
 * Few-shot selection: own posts in the target language, best ones first,
 * then the ones that share the most words with the topic.
 */
export function pickExamples(examples: Example[], topic: string, language: Language, limit = 3): Example[] {
  const topicWords = words(topic);
  const score = (e: Example): number => {
    const overlap = [...words(`${e.title} ${e.tags.join(" ")} ${e.text}`)].filter((w) => topicWords.has(w)).length;
    return (e.best ? 100 : 0) + overlap;
  };
  return examples
    .filter((e) => e.kind === "own" && (!e.language || e.language === language))
    .map((e) => ({ e, s: score(e) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.e);
}
