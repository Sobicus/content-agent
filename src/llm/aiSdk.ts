import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, isStepCount, jsonSchema, tool, type LanguageModel, type ToolSet } from "ai";
import { createOllama } from "ollama-ai-provider-v2";
import type { AppConfig, ModelRef, ProviderConfig, Stage } from "../core/config.js";
import { modelFor } from "../core/config.js";
import type { LlmClient, LlmRequest, LlmStep } from "./types.js";

function requireEnv(name: string, env: NodeJS.ProcessEnv): string {
  const value = env[name];
  if (!value) throw new Error(`Missing ${name}. Put it in your agent home .env (see \`content-agent init\`).`);
  return value;
}

export function createLanguageModel(provider: ProviderConfig, model: string, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  switch (provider.type) {
    case "anthropic":
      return createAnthropic({
        apiKey: requireEnv(provider.apiKeyEnv, env),
        ...(provider.baseURL ? { baseURL: provider.baseURL } : {}),
      })(model);
    case "ollama":
      return createOllama({ baseURL: provider.baseURL })(model);
    case "openai-compatible":
      return createOpenAICompatible({
        name: "openai-compatible",
        baseURL: provider.baseURL,
        ...(provider.apiKeyEnv ? { apiKey: requireEnv(provider.apiKeyEnv, env) } : {}),
      })(model);
  }
}

/**
 * LlmClient on top of the Vercel AI SDK. We call generateText for exactly one step and give it
 * tool definitions WITHOUT execute functions, so the SDK never runs tools by itself:
 * it returns the tool calls and our harness (src/harness/loop.ts) runs them.
 */
export class AiSdkClient implements LlmClient {
  constructor(
    private readonly model: LanguageModel,
    readonly id: string,
    private readonly ref: Pick<ModelRef, "maxOutputTokens" | "providerOptions"> = {},
  ) {}

  async step(request: LlmRequest): Promise<LlmStep> {
    const tools: ToolSet = {};
    for (const spec of request.tools) {
      tools[spec.name] = tool({
        description: spec.description,
        inputSchema: jsonSchema(spec.parameters as Parameters<typeof jsonSchema>[0]),
      });
    }
    const result = await generateText({
      model: this.model,
      system: request.system,
      messages: request.messages,
      ...(request.tools.length ? { tools } : {}),
      stopWhen: isStepCount(1),
      maxOutputTokens: this.ref.maxOutputTokens ?? 16000,
      ...(this.ref.providerOptions ? { providerOptions: this.ref.providerOptions as never } : {}),
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
    });
    return {
      text: result.text,
      toolCalls: result.toolCalls.map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input })),
      finishReason: result.finishReason,
      usage: { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 },
      messages: result.responseMessages,
    };
  }
}

/** One client per pipeline stage, so each stage can use its own provider and model. */
export function createStageClient(config: AppConfig, stage: Stage, env: NodeJS.ProcessEnv = process.env): LlmClient {
  const ref = modelFor(config, stage);
  const provider = config.llm.providers[ref.provider];
  if (!provider) {
    throw new Error(`Stage "${stage}" uses provider "${ref.provider}", which is not defined in config.llm.providers.`);
  }
  return new AiSdkClient(createLanguageModel(provider, ref.model, env), `${ref.provider}:${ref.model}`, ref);
}
