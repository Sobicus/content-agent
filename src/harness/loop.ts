import type { ModelMessage } from "ai";
import type { LlmClient, ToolCall, ToolSpec, Usage } from "../llm/types.js";
import { addUsage, ZERO_USAGE } from "../llm/types.js";

/**
 * A tool the agent can call. Built-in tools (web_search, web_fetch) and MCP tools
 * are both adapted to this shape, so the loop does not care where a tool comes from.
 */
export interface AgentTool extends ToolSpec {
  execute(input: unknown, signal?: AbortSignal): Promise<string>;
}

export type LoopEvent =
  | { type: "step"; step: number; text: string; toolCalls: ToolCall[]; usage: Usage }
  | { type: "tool-result"; call: ToolCall; output: string; isError: boolean; ms: number }
  | { type: "step-limit"; maxSteps: number };

export interface LoopOptions {
  llm: LlmClient;
  system: string;
  /** The task for this stage, sent as the first user message. */
  prompt: string;
  tools?: AgentTool[];
  maxSteps: number;
  onEvent?: (event: LoopEvent) => void;
  abortSignal?: AbortSignal;
  /** Tool outputs longer than this are cut, to keep the context small. */
  maxToolOutputChars?: number;
}

export interface LoopResult {
  text: string;
  messages: ModelMessage[];
  steps: number;
  toolCalls: Array<{ call: ToolCall; output: string; isError: boolean }>;
  usage: Usage;
  hitStepLimit: boolean;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[...truncated ${text.length - max} characters]`;
}

/**
 * The harness. This is the whole "agent":
 *
 *   1. send system prompt + conversation + tool list to the model
 *   2. if the model asked for tools: run them, append the results, go to 1
 *   3. if it answered with text only: that is the final answer
 *
 * A step limit keeps cost bounded; when it is reached, the model gets one last turn
 * and is told to answer with what it has.
 */
export async function runAgentLoop(options: LoopOptions): Promise<LoopResult> {
  const tools = options.tools ?? [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const maxOutput = options.maxToolOutputChars ?? 20000;
  const messages: ModelMessage[] = [{ role: "user", content: options.prompt }];
  const log: LoopResult["toolCalls"] = [];
  let usage = ZERO_USAGE;

  for (let step = 1; ; step++) {
    const lastChance = step > options.maxSteps;
    const result = await options.llm.step({
      system: options.system,
      messages,
      tools,
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    usage = addUsage(usage, result.usage);
    messages.push(...result.messages);
    options.onEvent?.({ type: "step", step, text: result.text, toolCalls: result.toolCalls, usage: result.usage });

    if (result.toolCalls.length === 0 || lastChance) {
      if (result.toolCalls.length > 0) {
        // Keep the history valid: every tool call needs a result, even one we refuse to run.
        messages.push({
          role: "tool",
          content: result.toolCalls.map((call) => ({
            type: "tool-result" as const,
            toolCallId: call.id,
            toolName: call.name,
            output: { type: "error-text" as const, value: "Not run: step limit reached." },
          })),
        });
      }
      return { text: result.text, messages, steps: step, toolCalls: log, usage, hitStepLimit: lastChance };
    }

    // Run all tool calls of this step in parallel and answer them in ONE tool message.
    const outputs = await Promise.all(
      result.toolCalls.map(async (call) => {
        const started = Date.now();
        const tool = byName.get(call.name);
        let output: string;
        let isError = false;
        if (!tool) {
          output = `Unknown tool "${call.name}". Available: ${[...byName.keys()].join(", ") || "none"}.`;
          isError = true;
        } else {
          try {
            output = truncate(await tool.execute(call.input, options.abortSignal), maxOutput);
          } catch (error) {
            output = `Tool failed: ${(error as Error).message}`;
            isError = true;
          }
        }
        options.onEvent?.({ type: "tool-result", call, output, isError, ms: Date.now() - started });
        return { call, output, isError };
      }),
    );
    log.push(...outputs);
    messages.push({
      role: "tool",
      content: outputs.map(({ call, output, isError }) => ({
        type: "tool-result" as const,
        toolCallId: call.id,
        toolName: call.name,
        output: isError ? { type: "error-text" as const, value: output } : { type: "text" as const, value: output },
      })),
    });

    if (step === options.maxSteps) {
      options.onEvent?.({ type: "step-limit", maxSteps: options.maxSteps });
      messages.push({
        role: "user",
        content: "Step limit reached. Do not call any more tools. Give your final answer now, in the required format, using what you already have.",
      });
    }
  }
}

/**
 * Asks once more when the final answer cannot be parsed: the parse error goes back to the model.
 * Used by stages that expect JSON or a <post> block.
 */
export async function parseWithRetry<T>(
  loop: LoopResult,
  options: Pick<LoopOptions, "llm" | "system" | "abortSignal" | "tools">,
  parse: (text: string) => T,
): Promise<{ value: T; usage: Usage }> {
  try {
    return { value: parse(loop.text), usage: ZERO_USAGE };
  } catch (error) {
    const messages: ModelMessage[] = [
      ...loop.messages,
      {
        role: "user",
        content: `Your answer could not be used: ${(error as Error).message}\nReply again with only the final answer in the required format.`,
      },
    ];
    const retry = await options.llm.step({
      system: options.system,
      messages,
      // Same tool list as the loop: some providers reject tool history without tool definitions.
      tools: options.tools ?? [],
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    return { value: parse(retry.text), usage: retry.usage };
  }
}
