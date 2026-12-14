import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Built-in assets ship next to the compiled code: <package>/skills, <package>/channels, <package>/templates.
 * Works from both src/core (tests, tsx) and dist/core (built package).
 */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const BUILTIN_SKILLS_DIR = join(PACKAGE_ROOT, "skills");
export const BUILTIN_CHANNELS_DIR = join(PACKAGE_ROOT, "channels");
export const TEMPLATES_DIR = join(PACKAGE_ROOT, "templates");
export const EVAL_TOPICS_FILE = join(PACKAGE_ROOT, "evals", "topics.json");
