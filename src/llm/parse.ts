import type { z } from "zod";

/**
 * Models are asked to answer with JSON inside a ```json fence (or with text inside <tag></tag>).
 * We parse it ourselves instead of relying on provider-specific "structured output" features,
 * so the same code works with Claude, Ollama and OpenAI-compatible servers.
 */
export class ParseError extends Error {}

function balancedObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function extractJson(text: string): unknown {
  const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n?```/g)].map((m) => m[1] ?? "");
  const candidates = [...fenced.reverse(), balancedObject(text) ?? ""].filter((c) => c.trim());
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next candidate
    }
  }
  throw new ParseError("No valid JSON object found in the model answer.");
}

export function parseJsonAnswer<T>(text: string, schema: z.ZodType<T>): T {
  const raw = extractJson(text);
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ParseError(
      `JSON does not match the expected shape: ${result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
    );
  }
  return result.data;
}

/** Text between <tag> and </tag> (the last occurrence wins). */
export function extractTag(text: string, tag: string): string {
  const matches = [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))];
  const last = matches.at(-1)?.[1];
  if (last === undefined) throw new ParseError(`No <${tag}>...</${tag}> block found in the model answer.`);
  return last.trim();
}
