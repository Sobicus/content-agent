import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_CHANNELS_DIR, BUILTIN_SKILLS_DIR } from "../src/core/assets.js";
import { getChannel, loadChannels } from "../src/core/channels.js";
import { initHome } from "../src/core/init.js";
import { loadPersona } from "../src/core/persona.js";
import { getSkill, loadSkills } from "../src/core/skills.js";
import { DraftStore, slugify } from "../src/drafts/store.js";
import type { AgentTool } from "../src/harness/loop.js";
import type { LlmRequest } from "../src/llm/types.js";
import { McpHub, type McpConnection } from "../src/mcp/hub.js";
import { AI_CLICHES, countHashtags, findBannedPhrases, hasErrors, runChecks } from "../src/pipeline/checks.js";
import { createDrafts, languagesFor, reviseDraft, type PipelineDeps } from "../src/pipeline/run.js";
import { normalizeResearch } from "../src/pipeline/stages.js";
import { publishDraft, PublishBlockedError } from "../src/publish/publish.js";
import { parseConfig } from "../src/core/config.js";
import { byStage, FakeLlm } from "./fakeLlm.js";
import { tempDir } from "./helpers.js";

const GOOD_POST = `One backfill doubled our warehouse bill.

dbt incremental models fall back to a full refresh when their state is gone.

What we changed:
1. Full refreshes need a flag.
2. Auto-suspend is 60 seconds.

What happens in your project when state is lost?

#dataengineering #dbt`;

const json = (value: unknown) => ({ text: "```json\n" + JSON.stringify(value) + "\n```" });

function setup() {
  const home = tempDir();
  initHome(home, "jordan");
  const persona = loadPersona(home, "jordan");
  const skills = loadSkills(BUILTIN_SKILLS_DIR, persona.paths.skills);
  const channel = getChannel(loadChannels([BUILTIN_CHANNELS_DIR]), "linkedin");
  const store = new DraftStore(persona.paths.drafts);
  return { home, persona, skills, channel, store };
}

const searchTool: AgentTool = {
  name: "web_search",
  description: "search",
  parameters: { type: "object" },
  execute: async () => "1. [tier 1] dbt docs https://docs.getdbt.com/docs/build/incremental-models",
};

function happyHandlers(log: string[] = []) {
  let researchCalls = 0;
  return byStage({
    brief: (req: LlmRequest) => {
      log.push("brief");
      const answered = JSON.stringify(req.messages).includes("Answers to your earlier questions");
      return json({
        topic: "dbt incremental models and full refresh costs",
        skill: "war-story",
        audience: "data engineers",
        angle: "cost",
        keyQuestions: ["What triggers a full refresh?"],
        personalNotes: answered ? "Our bill doubled in March" : "",
        questions: answered ? [] : ["What happened in your case?"],
        offTopicWarning: null,
      });
    },
    research: () => {
      log.push("research");
      researchCalls++;
      if (researchCalls === 1) return { toolCalls: [{ name: "web_search", input: { query: "dbt incremental full refresh" } }] };
      return json({
        summary: "Incremental models rebuild fully with --full-refresh.",
        sources: [
          { id: "S1", url: "https://docs.getdbt.com/docs/build/incremental-models", title: "Incremental models", notes: "full refresh" },
          { id: "S2", url: "https://www.w3schools.com/sql", title: "avoid me" },
        ],
        findings: [
          { claim: "--full-refresh rebuilds the model from scratch", sourceIds: ["S1"] },
          { claim: "Something only w3schools says", sourceIds: ["S2"] },
        ],
        gaps: [],
      });
    },
    plan: () => {
      log.push("plan");
      return json({ hook: "One backfill doubled our warehouse bill.", angle: "cost", points: ["cause", "fix"], takeaway: "flag full refreshes", hashtags: ["#dbt"] });
    },
    write: () => {
      log.push("write");
      return { text: `Here it is:\n<post>${GOOD_POST} It's a game-changer.</post>` };
    },
    factcheck: () => {
      log.push("factcheck");
      return json({
        claims: [
          { claim: "dbt falls back to full refresh when state is gone", status: "supported", sourceIds: ["S1"], note: "" },
          { claim: "Our bill doubled", status: "personal", sourceIds: [], note: "" },
        ],
        post: `${GOOD_POST} It's a game-changer.`,
        changes: [],
      });
    },
    edit: (req: LlmRequest) => {
      log.push("edit");
      expect(JSON.stringify(req.messages)).toContain("game-changer");
      return { text: `<post>${GOOD_POST}</post>\n- removed cliché` };
    },
  });
}

function deps(env: ReturnType<typeof setup>, llm: FakeLlm, extra: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    persona: env.persona,
    channel: env.channel,
    skills: env.skills,
    store: env.store,
    llm: () => llm,
    tools: async (stage) => (stage === "research" || stage === "factcheck" ? [searchTool] : []),
    maxSteps: () => 5,
    now: () => new Date("2026-12-14T09:30:00"),
    ...extra,
  };
}

describe("createDrafts", () => {
  it("runs every stage, asks clarifying questions and saves a reviewed-ready draft", async () => {
    const env = setup();
    const log: string[] = [];
    const llm = new FakeLlm(Array(20).fill(happyHandlers(log)));
    const asked: string[][] = [];
    const [draft, ...rest] = await createDrafts(
      deps(env, llm, {
        ask: async (q) => {
          asked.push(q);
          return ["Our bill doubled in March"];
        },
      }),
      { topic: "dbt full refresh cost" },
    );

    expect(rest).toEqual([]);
    expect(asked).toEqual([["What happened in your case?"]]);
    expect(log).toEqual(["brief", "brief", "research", "research", "plan", "write", "factcheck", "edit"]);
    expect(draft!.id).toBe("20261214-0930-dbt-full-refresh-cost");
    expect(draft!.brief.personalNotes).toBe("Our bill doubled in March");
    expect(draft!.brief.skill).toBe("war-story");
    // the avoided source and the finding that relied on it are gone
    expect(draft!.research.sources.map((s) => [s.id, s.tier])).toEqual([["S1", 1]]);
    expect(draft!.research.gaps[0]).toMatch(/w3schools says/);
    expect(draft!.post).toBe(GOOD_POST);
    expect(hasErrors(draft!.checks)).toBe(false);
    expect(draft!.usage.inputTokens).toBeGreaterThan(0);
    expect(draft!.models["write"]).toBe("fake:model");

    const saved = env.store.load(draft!.id);
    expect(saved.status).toBe("draft");
    const report = readFileSync(join(env.store.path(draft!.id), "report.md"), "utf8");
    expect(report).toContain("**supported** dbt falls back");
    expect(report).toContain("https://docs.getdbt.com/docs/build/incremental-models");
    expect(existsSync(join(env.store.path(draft!.id), "post.md"))).toBe(true);
  });

  it("keeps the author's explicit skill and skips questions when asked to", async () => {
    const env = setup();
    const llm = new FakeLlm(Array(20).fill(happyHandlers()));
    const [draft] = await createDrafts(deps(env, llm, { ask: async () => null }), { topic: "dbt", skill: "pitfalls" });
    expect(draft!.brief.skill).toBe("pitfalls");
    expect(llm.requests[0]!.system).toContain('the author already chose "pitfalls"');
  });

  it("rejects an unknown skill before calling the model", async () => {
    const env = setup();
    const llm = new FakeLlm([]);
    await expect(createDrafts(deps(env, llm), { topic: "x", skill: "nope" })).rejects.toThrow(/Unknown skill "nope"/);
    expect(llm.calls).toBe(0);
  });

  it("writes one draft per language and shares the research", async () => {
    const env = setup();
    const log: string[] = [];
    const llm = new FakeLlm(Array(30).fill(happyHandlers(log)));
    const drafts = await createDrafts(deps(env, llm), { topic: "dbt", languages: ["en", "ru"] });
    expect(drafts.map((d) => d.id)).toEqual(["20261214-0930-dbt-en", "20261214-0930-dbt-ru"]);
    expect(log.filter((s) => s === "research")).toHaveLength(2); // one tool step + final answer, once
    expect(log.filter((s) => s === "write")).toHaveLength(2);
    expect(llm.requests.find((r) => r.system.includes("[stage:write]") && r.system.includes("Write in Russian"))).toBeDefined();
  });

  it("puts persona files into prompts", async () => {
    const env = setup();
    const llm = new FakeLlm(Array(20).fill(happyHandlers()));
    await createDrafts(deps(env, llm), { topic: "dbt" });
    const write = llm.requests.find((r) => r.system.includes("[stage:write]"))!;
    expect(write.system).toContain("Jordan Lee");
    expect(write.system).toContain("The backfill that doubled our bill"); // few-shot example
    expect(write.system).toContain("Post format: War story");
    expect(write.system).toContain("max 3000 characters");
    const research = llm.requests.find((r) => r.system.includes("[stage:research]"))!;
    expect(research.system).toContain("docs.getdbt.com");
    expect(research.tools.map((t) => t.name)).toEqual(["web_search"]);
  });
});

describe("reviseDraft", () => {
  it("rewrites with the instruction, re-checks and records history", async () => {
    const env = setup();
    const llm = new FakeLlm(Array(30).fill(happyHandlers()));
    const d = deps(env, llm);
    const [draft] = await createDrafts(d, { topic: "dbt" });
    const before = llm.calls;
    const revised = await reviseDraft(d, draft!, "make it shorter");
    const stages = llm.requests.slice(before).map((r) => /\[stage:(\w+)\]/.exec(r.system)![1]);
    expect(stages).toEqual(["write", "factcheck", "edit"]); // no new plan on revision
    expect(JSON.stringify(llm.requests[before]!.messages)).toContain("make it shorter");
    expect(revised.history.map((h) => h.action)).toEqual(["created", "revised"]);
  });
});

describe("normalizeResearch", () => {
  it("drops duplicate ids and unknown source references", () => {
    const env = setup();
    const research = normalizeResearch(
      {
        summary: "",
        sources: [
          { id: "S1", url: "https://docs.getdbt.com/a", title: "", notes: "" },
          { id: "S1", url: "https://example.com/b", title: "", notes: "" },
        ],
        findings: [{ claim: "claim one", sourceIds: ["S1", "S9"] }],
        gaps: [],
      },
      env.persona,
    );
    expect(research.sources).toHaveLength(1);
    expect(research.findings[0]!.sourceIds).toEqual(["S1"]);
  });
});

describe("checks", () => {
  const env = setup();
  const skill = getSkill(env.skills, "war-story");
  const opts = { channel: env.channel, skill, style: env.persona.style.meta };

  it("passes a clean post", () => {
    expect(runChecks(GOOD_POST, opts).filter((c) => !c.ok && c.severity === "error")).toEqual([]);
  });

  it("catches length, clichés, markdown, hashtags and unverified claims", () => {
    const bad = `**Have you ever** wondered? Let's dive in.\n# Heading\n${"x".repeat(3000)}`;
    const results = runChecks(bad, {
      ...opts,
      claims: [{ claim: "Redis is single-threaded for everything", status: "contradicted", sourceIds: [], note: "" }],
      sourceCount: 0,
    });
    const failed = results.filter((r) => !r.ok).map((r) => r.id);
    expect(failed).toEqual(expect.arrayContaining(["length.channel", "style.banned", "format.plain-text", "format.hashtags", "facts.verified"]));
    expect(hasErrors(results)).toBe(true);
  });

  it("finds persona-banned phrases case-insensitively", () => {
    expect(findBannedPhrases("Here's The Thing about caches", ["here's the thing"])).toEqual(["here's the thing"]);
    expect(AI_CLICHES).toContain("delve");
    expect(countHashtags("#a text #b_c\n#ок")).toBe(3);
  });
});

describe("store", () => {
  it("makes readable unique ids and resolves fragments", async () => {
    expect(slugify("Redis: cache stampede in Node.js!")).toBe("redis-cache-stampede-in-node-js");
    expect(slugify("Кэш в Redis")).toBe("кэш-в-redis");
    const env = setup();
    const llm = new FakeLlm(Array(30).fill(happyHandlers()));
    await createDrafts(deps(env, llm), { topic: "dbt" });
    await createDrafts(deps(env, llm), { topic: "dbt" });
    expect(env.store.ids()).toEqual(["20261214-0930-dbt", "20261214-0930-dbt-2"]);
    expect(env.store.resolve("dbt-2").id).toBe("20261214-0930-dbt-2");
    expect(() => env.store.resolve("dbt")).toThrow(/several drafts/);
    expect(() => env.store.load("../../etc")).toThrow(/not found/);
  });
});

describe("languagesFor", () => {
  it("uses style.md unless overridden", () => {
    const env = setup();
    expect(languagesFor(env.persona)).toEqual(["en"]);
    expect(languagesFor({ ...env.persona, style: { ...env.persona.style, meta: { ...env.persona.style.meta, language: "both" } } })).toEqual(["en", "ru"]);
    expect(languagesFor(env.persona, ["ru", "ru"])).toEqual(["ru"]);
  });
});

describe("publishDraft", () => {
  async function prepared() {
    const env = setup();
    const llm = new FakeLlm(Array(20).fill(happyHandlers()));
    const [draft] = await createDrafts(deps(env, llm), { topic: "dbt" });
    const calls: Array<{ tool: string; args: Record<string, unknown>; env: Record<string, string> }> = [];
    const servers = parseConfig({ mcpServers: { linkedin: { command: "node" } } }).mcpServers;
    const hub = new McpHub(servers, async (_name, _config, extraEnv) => {
      const connection: McpConnection = {
        listTools: async () => [],
        callTool: async (tool, args) => {
          calls.push({ tool, args, env: extraEnv });
          return { isError: false, text: `Published: urn:li:share:7123 (${extraEnv["MCP_LINKEDIN_DRY_RUN"] ? "dry" : "live"})` };
        },
        close: async () => {},
      };
      return connection;
    });
    return { env, draft: draft!, hub, calls };
  }

  it("refuses without explicit confirmation", async () => {
    const { env, draft, hub, calls } = await prepared();
    await expect(publishDraft(hub, env.store, env.channel, draft, { confirmed: false, dryRun: false })).rejects.toThrow(PublishBlockedError);
    expect(calls).toEqual([]);
  });

  it("dry-runs through the server's env flag without changing status", async () => {
    const { env, draft, hub, calls } = await prepared();
    const after = await publishDraft(hub, env.store, env.channel, draft, { confirmed: true, dryRun: true });
    expect(calls[0]).toMatchObject({ tool: "create_post", args: { text: GOOD_POST, visibility: "PUBLIC" }, env: { MCP_LINKEDIN_DRY_RUN: "true" } });
    expect(after.status).toBe("draft");
    expect(after.history.at(-1)!.action).toBe("dry-run");
  });

  it("publishes once, stores the urn and blocks a second publish", async () => {
    const { env, draft, hub, calls } = await prepared();
    const after = await publishDraft(hub, env.store, env.channel, draft, { confirmed: true, dryRun: false, args: { visibility: "CONNECTIONS" } });
    expect(calls[0]!.args["visibility"]).toBe("CONNECTIONS");
    expect(after.status).toBe("published");
    expect(after.published?.urn).toBe("urn:li:share:7123");
    expect(env.store.load(draft.id).status).toBe("published");
    await expect(publishDraft(hub, env.store, env.channel, after, { confirmed: true, dryRun: false })).rejects.toThrow(/already published/);
  });

  it("blocks failed checks unless forced", async () => {
    const { env, draft, hub } = await prepared();
    draft.checks = [{ id: "facts.verified", ok: false, severity: "error", message: "bad" }];
    await expect(publishDraft(hub, env.store, env.channel, draft, { confirmed: true, dryRun: false })).rejects.toThrow(/--force/);
    const forced = await publishDraft(hub, env.store, env.channel, draft, { confirmed: true, dryRun: false, force: true });
    expect(forced.status).toBe("published");
  });
});
