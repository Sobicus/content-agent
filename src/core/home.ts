import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The agent home holds everything that belongs to the user and never goes to git:
 * config, keys, personas (profile, style, sources, examples, skills) and drafts.
 *
 *   ~/.content-agent/
 *     config.json
 *     .env
 *     channels/            optional overrides of built-in channels
 *     personas/<name>/
 *       profile.md style.md sources.md
 *       examples/ skills/ drafts/
 */
export function resolveHome(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const chosen = explicit ?? env["CONTENT_AGENT_HOME"];
  return resolve(chosen && chosen.trim() ? chosen : join(homedir(), ".content-agent"));
}

export interface HomePaths {
  root: string;
  config: string;
  env: string;
  channels: string;
  personas: string;
}

export function homePaths(root: string): HomePaths {
  return {
    root,
    config: join(root, "config.json"),
    env: join(root, ".env"),
    channels: join(root, "channels"),
    personas: join(root, "personas"),
  };
}

export interface PersonaPaths {
  root: string;
  profile: string;
  style: string;
  sources: string;
  examples: string;
  skills: string;
  drafts: string;
}

export function personaPaths(home: string, persona: string): PersonaPaths {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(persona)) {
    throw new Error(`Invalid persona name "${persona}": use letters, digits, dot, dash or underscore.`);
  }
  const root = join(homePaths(home).personas, persona);
  return {
    root,
    profile: join(root, "profile.md"),
    style: join(root, "style.md"),
    sources: join(root, "sources.md"),
    examples: join(root, "examples"),
    skills: join(root, "skills"),
    drafts: join(root, "drafts"),
  };
}

/** Loads KEY=value pairs from the home .env into process.env without overriding existing values. */
export function loadHomeEnv(home: string): void {
  const file = homePaths(home).env;
  if (!existsSync(file)) return;
  const before = { ...process.env };
  process.loadEnvFile(file);
  for (const [key, value] of Object.entries(before)) {
    if (value !== undefined) process.env[key] = value;
  }
}
