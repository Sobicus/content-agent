import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { homePaths } from "./home.js";

export const STAGES = ["brief", "research", "plan", "write", "factcheck", "edit", "style"] as const;
export type Stage = (typeof STAGES)[number];

const providerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("anthropic"),
    apiKeyEnv: z.string().default("ANTHROPIC_API_KEY"),
    baseURL: z.string().optional(),
  }),
  z.object({
    type: z.literal("ollama"),
    baseURL: z.string().default("http://localhost:11434/api"),
  }),
  z.object({
    type: z.literal("openai-compatible"),
    baseURL: z.string(),
    apiKeyEnv: z.string().optional(),
  }),
]);
export type ProviderConfig = z.infer<typeof providerSchema>;

const modelRefSchema = z.object({
  provider: z.string(),
  model: z.string(),
  maxOutputTokens: z.number().int().positive().optional(),
  /** Passed as-is to the AI SDK call, e.g. { "anthropic": { ... } }. */
  providerOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});
export type ModelRef = z.infer<typeof modelRefSchema>;

const mcpServerSchema = z.object({
  command: z.string(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  /** Names of variables copied from the agent's environment (e.g. keys from the home .env). Others are not passed. */
  passEnv: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  /** Pipeline stages that may call this server's tools (e.g. ["research"]). Publishing does not need this. */
  stages: z.array(z.enum(STAGES)).default([]),
});
export type McpServerConfig = z.infer<typeof mcpServerSchema>;

export const configSchema = z.object({
  defaultPersona: z.string().default("default"),
  llm: z
    .object({
      providers: z.record(z.string(), providerSchema).default({ anthropic: { type: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" } }),
      default: modelRefSchema.default({ provider: "anthropic", model: "claude-opus-5-5" }),
      stages: z.partialRecord(z.enum(STAGES), modelRefSchema).default({}),
    })
    .default({
      providers: { anthropic: { type: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" } },
      default: { provider: "anthropic", model: "claude-opus-5-5" },
      stages: {},
    }),
  search: z
    .object({
      provider: z.enum(["tavily", "none"]).default("tavily"),
      apiKeyEnv: z.string().default("TAVILY_API_KEY"),
      maxResults: z.number().int().min(1).max(20).default(6),
      maxPageChars: z.number().int().min(1000).default(12000),
    })
    .default({ provider: "tavily", apiKeyEnv: "TAVILY_API_KEY", maxResults: 6, maxPageChars: 12000 }),
  mcpServers: z.record(z.string(), mcpServerSchema).default({}),
  maxSteps: z.partialRecord(z.enum(STAGES), z.number().int().min(1).max(50)).default({}),
});
export type AppConfig = z.infer<typeof configSchema>;

export const DEFAULT_MAX_STEPS: Record<Stage, number> = {
  brief: 1,
  research: 14,
  plan: 1,
  write: 1,
  factcheck: 8,
  edit: 1,
  style: 1,
};

export function parseConfig(raw: unknown): AppConfig {
  const result = configSchema.safeParse(raw ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid config:\n${issues}`);
  }
  return result.data;
}

export function loadConfig(home: string): AppConfig {
  const file = homePaths(home).config;
  if (!existsSync(file)) return parseConfig({});
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot parse ${file}: ${(error as Error).message}`);
  }
  return parseConfig(raw);
}

export function modelFor(config: AppConfig, stage: Stage): ModelRef {
  return config.llm.stages[stage] ?? config.llm.default;
}

export function maxStepsFor(config: AppConfig, stage: Stage): number {
  return config.maxSteps[stage] ?? DEFAULT_MAX_STEPS[stage];
}
