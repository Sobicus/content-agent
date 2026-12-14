import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { TEMPLATES_DIR } from "./assets.js";
import { homePaths, personaPaths } from "./home.js";

export interface InitResult {
  created: string[];
  skipped: string[];
}

/** Copies a directory tree, never overwriting existing files. */
function copyTree(from: string, to: string, result: InitResult): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    const src = join(from, entry);
    const dst = join(to, entry);
    if (statSync(src).isDirectory()) {
      copyTree(src, dst, result);
    } else if (existsSync(dst)) {
      result.skipped.push(dst);
    } else {
      copyFileSync(src, dst);
      result.created.push(dst);
    }
  }
}

function copyOnce(src: string, dst: string, result: InitResult): void {
  if (existsSync(dst)) {
    result.skipped.push(dst);
    return;
  }
  copyFileSync(src, dst);
  result.created.push(dst);
}

/**
 * Creates the home folder (config, .env, a persona from the template).
 * Safe to run again: existing files are kept as they are.
 */
export function initHome(home: string, persona: string, templatesDir = TEMPLATES_DIR): InitResult {
  const result: InitResult = { created: [], skipped: [] };
  const paths = homePaths(home);
  mkdirSync(paths.root, { recursive: true });
  mkdirSync(paths.channels, { recursive: true });
  copyOnce(join(templatesDir, "config.json"), paths.config, result);
  copyOnce(join(templatesDir, "env.example"), paths.env, result);
  const p = personaPaths(home, persona);
  copyTree(join(templatesDir, "persona"), p.root, result);
  mkdirSync(p.drafts, { recursive: true });
  return result;
}
