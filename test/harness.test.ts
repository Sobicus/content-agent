import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseWithRetry, runAgentLoop, type AgentTool, type LoopEvent } from "../src/harness/loop.js";
import { AiSdkClient, createStageClient } from "../src/llm/aiSdk.js";
import { parseConfig } from "../src/core/config.js";
import { extractJson, extractTag, parseJsonAnswer, ParseError } from "../src/llm/parse.js";
import { FakeLlm } from "./fakeLlm.js";

const echo: AgentTool = {
  name: "echo",
  description: "Echo",
  parameters: { type: "object", properties: { v: { type: "string" } } },
  async execute(input) {
    return `echo:${(input as { v: string }).v}`;
  },
};

const broken: AgentTool = {
  name: "broken",
  description: "Always fails",
  parameters: { type: "object" },
  async execute() {
    throw new Error("boom");
  },
};

describe("runAgentLoop", () => {
  it("returns text directly when no tools are called", async () => {
    const llm = new FakeLlm([{ text: "done" }]);
    const result = await runAgentLoop({ llm, system: "s", prompt: "p", maxSteps: 3 });
    expect(result).toMatchObject({ text: "done", steps: 1, hitStepLimit: false });
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it("runs tools, feeds results back and finishes", async () => {
    const llm = new FakeLlm([
      { toolCalls: [{ name: "echo", input: { v: "a" } }, { name: "broken", input: {} }, { name: "nope", input: {} }] },
      { text: "final" },
    ]);
    const events: LoopEvent[] = [];
    const result = await runAgentLoop({ llm, system: "s", prompt: "p", tools: [echo, broken], maxSteps: 5, onEvent: (e) => events.push(e) });

    expect(result.text).toBe("final");
    expect(result.steps).toBe(2);
    expect(result.toolCalls.map((t) => [t.call.name, t.isError])).toEqual([
      ["echo", false],
      ["broken", true],
      ["nope", true],
    ]);
    // The second request carries ONE tool message with all three results.
    const second = llm.requests[1]!;
    const toolMessage = second.messages.at(-1)!;
    expect(toolMessage.role).toBe("tool");
    expect(JSON.stringify(toolMessage.content)).toContain("echo:a");
    expect(JSON.stringify(toolMessage.content)).toContain("Tool failed: boom");
    expect(JSON.stringify(toolMessage.content)).toContain('Unknown tool \\"nope\\"');
    expect(second.tools.map((t) => t.name)).toEqual(["echo", "broken"]);
    expect(events.filter((e) => e.type === "tool-result")).toHaveLength(3);
  });

  it("stops at the step limit and asks for a final answer", async () => {
    const call = { toolCalls: [{ name: "echo", input: { v: "x" } }] };
    const llm = new FakeLlm([call, call, { text: "forced", ...call }]);
    const result = await runAgentLoop({ llm, system: "s", prompt: "p", tools: [echo], maxSteps: 2 });
    expect(result).toMatchObject({ text: "forced", steps: 3, hitStepLimit: true });
    expect(JSON.stringify(llm.requests[2]!.messages.at(-1))).toContain("Step limit reached");
    // the unanswered call from the last turn still gets a result, so the history stays valid
    expect(result.messages.at(-1)!.role).toBe("tool");
  });

  it("truncates long tool output", async () => {
    const big: AgentTool = { ...echo, name: "big", execute: async () => "x".repeat(100) };
    const llm = new FakeLlm([{ toolCalls: [{ name: "big", input: {} }] }, { text: "ok" }]);
    const result = await runAgentLoop({ llm, system: "s", prompt: "p", tools: [big], maxSteps: 3, maxToolOutputChars: 10 });
    expect(result.toolCalls[0]!.output).toMatch(/^x{10}\n\[\.\.\.truncated 90 characters\]$/);
  });
});

describe("parseWithRetry", () => {
  it("asks again with the parse error", async () => {
    const llm = new FakeLlm([{ text: "not json" }, { text: '```json\n{"a": 1}\n```' }]);
    const loop = await runAgentLoop({ llm, system: "s", prompt: "p", maxSteps: 1 });
    const { value } = await parseWithRetry(loop, { llm, system: "s" }, (t) => parseJsonAnswer(t, z.object({ a: z.number() })));
    expect(value).toEqual({ a: 1 });
    expect(JSON.stringify(llm.requests[1]!.messages.at(-1))).toContain("could not be used");
  });
});

describe("parse", () => {
  it("finds fenced or bare JSON", () => {
    expect(extractJson('text\n```json\n{"x": "}"}\n```')).toEqual({ x: "}" });
    expect(extractJson('Here: {"a": {"b": [1, 2]}} trailing')).toEqual({ a: { b: [1, 2] } });
    expect(() => extractJson("nothing")).toThrow(ParseError);
  });

  it("validates shape", () => {
    expect(() => parseJsonAnswer('{"a": "x"}', z.object({ a: z.number() }))).toThrow(/a: /);
  });

  it("extracts the last tagged block", () => {
    expect(extractTag("<post>one</post> and <post>\n two \n</post>", "post")).toBe("two");
    expect(() => extractTag("none", "post")).toThrow(/<post>/);
  });
});

describe("AiSdkClient", () => {
  it("maps one AI SDK step to text, tool calls and messages without running tools", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          { type: "text", text: "Let me search." },
          { type: "tool-call", toolCallId: "c1", toolName: "web_search", input: JSON.stringify({ query: "redis" }) },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage: {
          inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        warnings: [],
      }),
    });
    const client = new AiSdkClient(model, "mock:model");
    const step = await client.step({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "web_search", description: "search", parameters: { type: "object", properties: { query: { type: "string" } } } }],
    });
    expect(step.text).toBe("Let me search.");
    expect(step.toolCalls).toEqual([{ id: "c1", name: "web_search", input: { query: "redis" } }]);
    expect(step.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
    expect(step.messages[0]!.role).toBe("assistant");
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("explains a missing key and an unknown provider", () => {
    const config = parseConfig({});
    expect(() => createStageClient(config, "write", {})).toThrow(/Missing ANTHROPIC_API_KEY/);
    const bad = parseConfig({ llm: { stages: { write: { provider: "nope", model: "m" } } } });
    expect(() => createStageClient(bad, "write", { ANTHROPIC_API_KEY: "k" })).toThrow(/provider "nope"/);
    expect(createStageClient(config, "write", { ANTHROPIC_API_KEY: "k" }).id).toBe("anthropic:claude-opus-5-5");
  });
});
