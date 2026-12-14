import type { ModelMessage } from "ai";

/**
 * The only thing the harness needs from a language model: take the conversation and the
 * available tools, return ONE step - text and/or tool calls. The harness decides what happens next.
 * Keeping this interface tiny makes the loop easy to read and easy to test with a scripted fake.
 */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the tool input (object). */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmRequest {
  system: string;
  messages: ModelMessage[];
  tools: ToolSpec[];
  abortSignal?: AbortSignal;
}

export interface LlmStep {
  text: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: Usage;
  /** Messages to append to the conversation (assistant turn, with any reasoning/tool-call parts). */
  messages: ModelMessage[];
}

export interface LlmClient {
  /** "provider:model", for logs and draft metadata. */
  readonly id: string;
  step(request: LlmRequest): Promise<LlmStep>;
}

export function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };
