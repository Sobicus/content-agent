import type { LlmClient, LlmRequest, LlmStep, ToolCall } from "../src/llm/types.js";

export interface ScriptedStep {
  text?: string;
  toolCalls?: Array<Omit<ToolCall, "id"> & { id?: string }>;
}

/**
 * A language model that plays back a script. Each call to step() returns the next entry,
 * or the result of a function that can look at the request (e.g. to answer by stage).
 */
export class FakeLlm implements LlmClient {
  readonly id = "fake:model";
  readonly requests: LlmRequest[] = [];
  private index = 0;

  constructor(private readonly script: Array<ScriptedStep | ((req: LlmRequest) => ScriptedStep)>) {}

  async step(request: LlmRequest): Promise<LlmStep> {
    this.requests.push({ ...request, messages: [...request.messages] });
    const entry = this.script[this.index++];
    if (!entry) throw new Error(`FakeLlm: script exhausted after ${this.index - 1} steps`);
    const scripted = typeof entry === "function" ? entry(request) : entry;
    const toolCalls = (scripted.toolCalls ?? []).map((c, i) => ({ id: c.id ?? `call_${this.index}_${i}`, name: c.name, input: c.input }));
    const text = scripted.text ?? "";
    return {
      text,
      toolCalls,
      finishReason: toolCalls.length ? "tool-calls" : "stop",
      usage: { inputTokens: 10, outputTokens: 5 },
      messages: [
        {
          role: "assistant",
          content: [
            ...(text ? [{ type: "text" as const, text }] : []),
            ...toolCalls.map((c) => ({ type: "tool-call" as const, toolCallId: c.id, toolName: c.name, input: c.input })),
          ],
        },
      ],
    };
  }

  get calls(): number {
    return this.index;
  }
}

/** Routes a step by the stage marker that every stage puts into its system prompt. */
export function byStage(handlers: Record<string, ScriptedStep | ((req: LlmRequest) => ScriptedStep)>): (req: LlmRequest) => ScriptedStep {
  return (req) => {
    const stage = /\[stage:(\w+)\]/.exec(req.system)?.[1] ?? "";
    const handler = handlers[stage];
    if (!handler) throw new Error(`No fake handler for stage "${stage}"`);
    return typeof handler === "function" ? handler(req) : handler;
  };
}
