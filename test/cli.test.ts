import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { buildProgram, type CliIo } from "../src/cli/program.js";
import { initHome } from "../src/core/init.js";
import { loadPersona } from "../src/core/persona.js";
import type { LlmRequest } from "../src/llm/types.js";
import { McpHub, type McpConnection } from "../src/mcp/hub.js";
import { parseConfig } from "../src/core/config.js";
import { CliGateway } from "../src/review/cliGateway.js";
import { learnStyle } from "../src/style/learn.js";
import { runEvals, scoreDraft } from "../src/evals/evals.js";
import { byStage, FakeLlm } from "./fakeLlm.js";
import { tempDir, writeFiles } from "./helpers.js";

const POST = `Your Redis cache can take the database down.

When a hot key expires, every request misses at once and hits the DB.

Three fixes:
1. Lock while one request rebuilds.
2. Refresh early with jitter.
3. Serve stale while revalidating.

Which one do you use?

#redis #backend`;

const json = (v: unknown) => ({ text: "```json\n" + JSON.stringify(v) + "\n```" });

function fakeModel(): FakeLlm {
  const handler = byStage({
    brief: json({ topic: "Redis cache stampede", skill: "pitfalls", audience: "backend devs", angle: "", keyQuestions: [], personalNotes: "", questions: [], offTopicWarning: null }),
    research: json({
      summary: "s",
      sources: [{ id: "S1", url: "https://docs.getdbt.com/x", title: "Doc", notes: "" }],
      findings: [{ claim: "expiry causes misses", sourceIds: ["S1"] }],
      gaps: [],
    }),
    plan: json({ hook: "Your Redis cache can take the DB down", points: ["p"], hashtags: [] }),
    write: (req: LlmRequest) => ({ text: `<post>${JSON.stringify(req.messages).includes("make it shorter") ? POST.replace("Which one do you use?\n\n", "") : POST}</post>` }),
    factcheck: (req: LlmRequest) => {
      const post = /## Post to check\n([\s\S]*)$/.exec(String((req.messages[0] as { content: string }).content))![1]!;
      return json({ claims: [{ claim: "expiry causes misses", status: "supported", sourceIds: ["S1"], note: "" }], post, changes: [] });
    },
    edit: (req: LlmRequest) => ({ text: `<post>${/## Post\n([\s\S]*)$/.exec(String((req.messages[0] as { content: string }).content))![1]!}</post>` }),
    style: { text: "<style>---\nlanguage: en\nemoji: none\nhashtags: { min: 1, max: 3 }\nbannedPhrases: [\"synergy\"]\n---\n# Voice\nDry and direct.</style>" },
  });
  return new FakeLlm(Array(200).fill(handler));
}

function fakeHub(published: Array<Record<string, unknown>>): McpHub {
  const servers = parseConfig({ mcpServers: { linkedin: { command: "node" } } }).mcpServers;
  return new McpHub(servers, async (_n, _c, env) => {
    const connection: McpConnection = {
      listTools: async () => [],
      callTool: async (_tool, args) => {
        published.push({ ...args, dry: env["MCP_LINKEDIN_DRY_RUN"] === "true" });
        return { isError: false, text: "Post published: urn:li:share:42" };
      },
      close: async () => {},
    };
    return connection;
  });
}

/** Feeds the next scripted answer whenever the gateway prints a question (output without a trailing newline). */
function scriptedGateway(answers: string[], transcript: string[]): () => CliGateway {
  return () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      transcript.push(text);
      if (!text.endsWith("\n")) {
        const next = answers.shift();
        setImmediate(() => input.write(`${next ?? "q"}\n`));
      }
    });
    return new CliGateway(input, output);
  };
}

async function run(home: string, args: string[], io: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const llm = fakeModel();
  const published: Array<Record<string, unknown>> = [];
  const program = buildProgram({
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    appOptions: { llm: () => llm, searchProvider: null, hub: fakeHub(published) },
    ...io,
  });
  program.exitOverride();
  await program.parseAsync(["node", "content-agent", "--home", home, "--persona", "me", ...args]);
  return { out: out.join("\n"), err: err.join("\n"), llm, published };
}

describe("cli", () => {
  it("init, personas, skills", async () => {
    const home = tempDir();
    const init = await run(home, ["init"]);
    expect(init.out).toContain("Next steps");
    expect(existsSync(join(home, "personas", "me", "profile.md"))).toBe(true);
    expect((await run(home, ["personas"])).out).toBe("me  (default)");
    const skills = (await run(home, ["skills"])).out;
    expect(skills).toContain("war-story");
    expect(skills.split("\n")).toHaveLength(6);
  });

  it("drafts non-interactively, then lists and shows", async () => {
    const home = tempDir();
    await run(home, ["init"]);
    const drafted = await run(home, ["draft", "Redis", "cache", "stampede", "--skill", "pitfalls"]);
    expect(drafted.err).toContain("→ research");
    expect(drafted.err).toContain("No search key");
    expect(drafted.out).toContain("Your Redis cache can take the database down.");
    expect(drafted.out).toContain("[supported] expiry causes misses");
    expect(drafted.out).toContain("Review with: content-agent review");
    expect(drafted.published).toEqual([]); // nothing published without review

    const list = (await run(home, ["list"])).out;
    expect(list).toMatch(/redis-cache-stampede\s+draft\s+pitfalls/);
    expect((await run(home, ["show", "redis"])).out).toContain("Sources:");
    expect((await run(home, ["list", "--status", "published"])).out).toBe("No drafts.");
  });

  it("reviews interactively: revise, then publish only after typing publish", async () => {
    const home = tempDir();
    await run(home, ["init"]);
    await run(home, ["draft", "Redis cache stampede", "--no-review"]);
    const transcript: string[] = [];
    const reviewed = await run(home, ["review", "redis"], {
      gateway: scriptedGateway(["r make it shorter", "p", "no", "p", "publish"], transcript),
    });
    expect(reviewed.err).toContain(": published");
    expect(reviewed.published).toEqual([{ text: POST.replace("Which one do you use?\n\n", ""), visibility: "PUBLIC", dry: false }]);
    expect(transcript.join("")).toContain("Not published.");
    const draftDir = join(home, "personas", "me", "drafts");
    const id = readdirSync(draftDir)[0]!;
    const saved = JSON.parse(readFileSync(join(draftDir, id, "draft.json"), "utf8"));
    expect(saved.status).toBe("published");
    expect(saved.published.urn).toBe("urn:li:share:42");
    expect(saved.history.map((h: { action: string }) => h.action)).toEqual(["created", "revised", "published"]);
  });

  it("dry-run publish never changes status", async () => {
    const home = tempDir();
    await run(home, ["init"]);
    await run(home, ["draft", "Redis cache stampede", "--no-review"]);
    const result = await run(home, ["publish", "redis", "--dry-run"], { gateway: scriptedGateway(["y"], []) });
    expect(result.out).toContain("Dry run done");
    expect(result.published).toEqual([expect.objectContaining({ dry: true })]);
    expect((await run(home, ["list"])).out).toMatch(/\sdraft\s/);
  });

  it("refuses to publish without a terminal", async () => {
    const home = tempDir();
    await run(home, ["init"]);
    await run(home, ["draft", "Redis cache stampede", "--no-review"]);
    await expect(run(home, ["publish", "redis"])).rejects.toThrow(/interactive terminal/);
  });

  it("rejects a bad --lang", async () => {
    const home = tempDir();
    await run(home, ["init"]);
    await expect(run(home, ["draft", "x", "--lang", "de"])).rejects.toThrow(/--lang/);
  });
});

describe("style learn", () => {
  it("writes style.md from own posts and backs up the old one", async () => {
    const home = tempDir();
    initHome(home, "me");
    writeFiles(join(home, "personas", "me", "examples"), { "two.md": "Second post text" });
    const persona = loadPersona(home, "me");
    const result = await learnStyle(fakeModel(), persona, new Date("2026-12-14T10:00:00Z"));
    expect(readFileSync(result.file, "utf8")).toContain("Dry and direct.");
    expect(result.backup && existsSync(result.backup)).toBe(true);
    expect(loadPersona(home, "me").style.meta.bannedPhrases).toEqual(["synergy"]);
  });

  it("needs at least two own posts", async () => {
    const home = tempDir();
    initHome(home, "me");
    await expect(learnStyle(fakeModel(), loadPersona(home, "me"))).rejects.toThrow(/at least 2/);
  });
});

describe("evals", () => {
  it("scores drafts and writes a report outside the persona drafts", async () => {
    const home = tempDir();
    initHome(home, "me");
    const { createApp } = await import("../src/app.js");
    const llm = fakeModel();
    const app = createApp({ home, persona: "me", llm: () => llm, searchProvider: null, hub: fakeHub([]) });
    const report = await runEvals(app.deps(), [{ topic: "Redis cache stampede" }, { topic: "Bad", skill: "nope" }], join(home, "evals"));
    expect(report.scores[0]).toMatchObject({ passed: true, trustedSources: 1 });
    expect(report.scores[1]).toMatchObject({ passed: false, error: expect.stringMatching(/Unknown skill/) });
    expect(report.passRate).toBe(0.5);
    expect(existsSync(report.file)).toBe(true);
    expect(app.store.ids()).toEqual([]);
    expect(scoreDraft("t", app.store.list()[0] ?? ({ checks: [], research: { sources: [] }, post: "", usage: { inputTokens: 0, outputTokens: 0 } } as never)).passed).toBe(false);
  });
});
