import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_CHANNELS_DIR } from "../src/core/assets.js";
import { getChannel, loadChannels } from "../src/core/channels.js";
import { loadConfig, maxStepsFor, modelFor, parseConfig } from "../src/core/config.js";
import { parseFrontmatter, stripComments } from "../src/core/frontmatter.js";
import { personaPaths, resolveHome } from "../src/core/home.js";
import { initHome } from "../src/core/init.js";
import { listPersonas, loadPersona, pickExamples, type Example } from "../src/core/persona.js";
import { parseSources, tierOf } from "../src/core/sources.js";
import { tempDir, writeFiles } from "./helpers.js";

describe("frontmatter", () => {
  it("splits yaml and body", () => {
    const { data, body } = parseFrontmatter("---\nname: x\nlist: [a, b]\n---\nHello\n");
    expect(data).toEqual({ name: "x", list: ["a", "b"] });
    expect(body).toBe("Hello");
  });

  it("handles files without frontmatter and CRLF", () => {
    expect(parseFrontmatter("just text").data).toEqual({});
    expect(parseFrontmatter("---\r\na: 1\r\n---\r\nbody").data).toEqual({ a: 1 });
  });

  it("strips html comments", () => {
    expect(stripComments("<!-- hint -->\n\n\nText")).toBe("Text");
  });
});

describe("home", () => {
  it("prefers explicit path, then env, then ~/.content-agent", () => {
    expect(resolveHome("/tmp/x", {})).toMatch(/x$/);
    expect(resolveHome(undefined, { CONTENT_AGENT_HOME: "/tmp/y" })).toMatch(/y$/);
    expect(resolveHome(undefined, {})).toMatch(/\.content-agent$/);
  });

  it("rejects unsafe persona names", () => {
    expect(() => personaPaths("/h", "../evil")).toThrow(/Invalid persona/);
  });
});

describe("config", () => {
  it("fills defaults with Claude as the default model", () => {
    const config = parseConfig({});
    expect(config.llm.default).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(config.search.provider).toBe("tavily");
    expect(maxStepsFor(config, "research")).toBeGreaterThan(1);
  });

  it("uses per-stage model overrides", () => {
    const config = parseConfig({
      llm: {
        providers: { anthropic: { type: "anthropic" }, local: { type: "ollama" } },
        default: { provider: "anthropic", model: "claude-opus-5-5" },
        stages: { write: { provider: "local", model: "llama3" } },
      },
    });
    expect(modelFor(config, "write").model).toBe("llama3");
    expect(modelFor(config, "factcheck").model).toBe("claude-opus-5-5");
  });

  it("reports readable errors", () => {
    expect(() => parseConfig({ search: { provider: "bing" } })).toThrow(/search\.provider/);
  });

  it("loads defaults when config.json is missing", () => {
    expect(loadConfig(tempDir()).defaultPersona).toBe("default");
  });
});

describe("sources", () => {
  const policy = parseSources(`
## Tier 1: primary
- nodejs.org
- https://docs.nestjs.com/techniques/caching
## Tier 2: trusted people
- Martin Fowler (martinfowler.com)
## Avoid
- www.w3schools.com
## Notes
- ignored.com
`);

  it("extracts domains per tier", () => {
    expect(policy.tier1).toEqual(["nodejs.org", "docs.nestjs.com"]);
    expect(policy.tier2).toEqual(["martinfowler.com"]);
    expect(policy.avoid).toEqual(["w3schools.com"]);
  });

  it("rates urls", () => {
    expect(tierOf("https://nodejs.org/api/events.html", policy)).toBe(1);
    expect(tierOf("https://sub.martinfowler.com/x", policy)).toBe(2);
    expect(tierOf("https://example.com", policy)).toBe(3);
    expect(tierOf("https://www.w3schools.com/js", policy)).toBeNull();
  });
});

describe("channels", () => {
  it("loads the built-in linkedin channel", () => {
    const linkedin = getChannel(loadChannels([BUILTIN_CHANNELS_DIR]), "linkedin");
    expect(linkedin.maxLength).toBe(3000);
    expect(linkedin.publish).toMatchObject({ server: "linkedin", tool: "create_post", textArg: "text" });
  });

  it("lets the home folder override a channel", () => {
    const dir = tempDir();
    writeFiles(dir, { "linkedin.md": "---\nname: linkedin\nmaxLength: 1200\n---\nShort posts only." });
    const linkedin = getChannel(loadChannels([BUILTIN_CHANNELS_DIR, dir]), "linkedin");
    expect(linkedin.maxLength).toBe(1200);
    expect(linkedin.publish).toBeUndefined();
  });

  it("names available channels on a miss", () => {
    expect(() => getChannel(loadChannels([BUILTIN_CHANNELS_DIR]), "x")).toThrow(/Available: linkedin/);
  });
});

describe("init and persona", () => {
  it("creates home from templates and never overwrites", () => {
    const home = tempDir();
    const first = initHome(home, "me");
    expect(first.created.length).toBeGreaterThan(4);
    expect(existsSync(join(home, "config.json"))).toBe(true);
    expect(existsSync(join(home, ".env"))).toBe(true);
    expect(existsSync(personaPaths(home, "me").drafts)).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "config.json"), "utf8")).defaultPersona).toBe("me");

    writeFiles(home, { "personas/me/profile.md": "# Me, edited" });
    const second = initHome(home, "me");
    expect(second.created).toEqual([]);
    expect(readFileSync(join(home, "personas/me/profile.md"), "utf8")).toBe("# Me, edited");
  });

  it("keeps an existing config's default persona when adding another persona", () => {
    const home = tempDir();
    initHome(home, "me");
    const added = initHome(home, "brand");
    expect(added.skipped).toContain(join(home, "config.json"));
    expect(JSON.parse(readFileSync(join(home, "config.json"), "utf8")).defaultPersona).toBe("me");
    expect(existsSync(personaPaths(home, "brand").profile)).toBe(true);
  });

  it("rejects a bad persona name before writing anything", () => {
    const home = join(tempDir(), "fresh");
    expect(() => initHome(home, "../evil")).toThrow();
    expect(existsSync(home)).toBe(false);
  });

  it("loads the template persona", () => {
    const home = tempDir();
    initHome(home, "jordan");
    const persona = loadPersona(home, "jordan");
    expect(persona.profile).toContain("Content pillars");
    expect(persona.profile).not.toContain("<!--");
    expect(persona.style.meta.language).toBe("en");
    expect(persona.style.meta.bannedPhrases).toContain("game-changer");
    expect(persona.sources.tier1).toContain("docs.getdbt.com");
    expect(persona.sources.avoid).toContain("w3schools.com");
    expect(persona.examples).toHaveLength(1);
    expect(persona.examples[0]).toMatchObject({ kind: "own", best: true });
    expect(listPersonas(join(home, "personas"))).toEqual(["jordan"]);
  });

  it("explains how to create a missing persona", () => {
    expect(() => loadPersona(tempDir(), "ghost")).toThrow(/content-agent init --persona ghost/);
  });
});

describe("pickExamples", () => {
  const ex = (over: Partial<Example>): Example => ({ file: "f", title: "t", kind: "own", best: false, tags: [], text: "", ...over });

  it("prefers best, then topic overlap, and skips inspiration", () => {
    const picked = pickExamples(
      [
        ex({ title: "kafka", text: "kafka consumer lag" }),
        ex({ title: "redis", text: "redis cache stampede", tags: ["redis"] }),
        ex({ title: "best", best: true, text: "anything" }),
        ex({ title: "insp", kind: "inspiration", text: "redis redis redis" }),
        ex({ title: "ru", language: "ru", text: "redis" }),
      ],
      "Redis cache stampede in Node",
      "en",
      2,
    );
    expect(picked.map((e) => e.title)).toEqual(["best", "redis"]);
  });
});
