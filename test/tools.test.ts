import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/core/config.js";
import { parseSources } from "../src/core/sources.js";
import { McpHub, type ConnectFn, type McpConnection } from "../src/mcp/hub.js";
import { createSearchTools, fetchAsText, TavilyProvider, type SearchProvider, type SearchQuery } from "../src/search/search.js";

const policy = parseSources("## Tier 1\n- nodejs.org\n## Tier 2\n- martinfowler.com\n## Avoid\n- spam.com\n");

class FakeSearch implements SearchProvider {
  queries: SearchQuery[] = [];
  async search(q: SearchQuery) {
    this.queries.push(q);
    return [
      { title: "Events", url: "https://nodejs.org/api/events.html", snippet: "EventEmitter" },
      { title: "Spam", url: "https://spam.com/x", snippet: "junk" },
      { title: "Blog", url: "https://random.dev/post", snippet: "post" },
    ];
  }
  async fetchPage(url: string) {
    return `content of ${url}`;
  }
}

describe("search tools", () => {
  it("searches trusted domains first, hides avoided ones and labels tiers", async () => {
    const provider = new FakeSearch();
    const [search] = createSearchTools({ provider, policy, maxResults: 5, maxPageChars: 1000 });
    const out = await search!.execute({ query: "node events" });
    expect(provider.queries[0]).toMatchObject({ includeDomains: ["nodejs.org", "martinfowler.com"], excludeDomains: ["spam.com"] });
    expect(out).toContain("[tier 1] Events");
    expect(out).toContain("[tier 3] Blog");
    expect(out).not.toContain("spam.com");

    await search!.execute({ query: "node events", scope: "any" });
    expect(provider.queries[1]!.includeDomains).toBeUndefined();
  });

  it("validates input and refuses avoided pages", async () => {
    const tools = createSearchTools({ provider: new FakeSearch(), policy, maxResults: 5, maxPageChars: 10 });
    const fetchTool = tools.find((t) => t.name === "web_fetch")!;
    await expect(tools[0]!.execute({})).rejects.toThrow();
    expect(await fetchTool.execute({ url: "https://spam.com/a" })).toMatch(/^Refused/);
    expect(await fetchTool.execute({ url: "https://nodejs.org/api" })).toMatch(/\[tier 1\]\n\ncontent of\n\[\.\.\.page truncated\]$/);
    expect(fetchTool.parameters).toMatchObject({ type: "object", required: ["url"] });
  });

  it("offers only web_fetch without a search provider", () => {
    expect(createSearchTools({ provider: null, policy, maxResults: 5, maxPageChars: 10 }).map((t) => t.name)).toEqual(["web_fetch"]);
  });
});

describe("TavilyProvider", () => {
  it("calls search and extract with bearer auth", async () => {
    const calls: Array<{ url: string; body: unknown; auth: string | null }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      const payload = url.endsWith("/search")
        ? { results: [{ title: "T", url: "https://a.com", content: "c" }] }
        : { results: [{ url: "https://a.com", raw_content: "page" }] };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as typeof fetch;
    const tavily = new TavilyProvider("tvly-test", fakeFetch);
    expect(await tavily.search({ query: "q", maxResults: 3, includeDomains: ["a.com"] })).toEqual([{ title: "T", url: "https://a.com", snippet: "c" }]);
    expect(await tavily.fetchPage("https://a.com")).toBe("page");
    expect(calls[0]).toMatchObject({ url: "https://api.tavily.com/search", auth: "Bearer tvly-test", body: { query: "q", max_results: 3, include_domains: ["a.com"] } });
    expect(calls[1]).toMatchObject({ url: "https://api.tavily.com/extract", body: { urls: ["https://a.com"] } });
  });

  it("reports HTTP errors and failed extracts", async () => {
    const failing = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
    await expect(new TavilyProvider("k", failing).search({ query: "q", maxResults: 1 })).rejects.toThrow(/HTTP 401 bad key/);
    const empty = (async () => new Response(JSON.stringify({ results: [], failed_results: [{ error: "blocked" }] }))) as unknown as typeof fetch;
    await expect(new TavilyProvider("k", empty).fetchPage("https://x.com")).rejects.toThrow(/blocked/);
  });
});

describe("fetchAsText", () => {
  it("turns html into readable text", async () => {
    const html = "<html><head><style>x{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>A &amp; B</p></body></html>";
    const fakeFetch = (async () => new Response(html)) as unknown as typeof fetch;
    expect(await fetchAsText("https://x.com", fakeFetch)).toBe("Title\nA & B");
  });
});

describe("McpHub", () => {
  function fakeConnect(log: string[]): ConnectFn {
    return async (name, _config, extraEnv) => {
      log.push(`connect ${name} ${JSON.stringify(extraEnv)}`);
      const connection: McpConnection = {
        listTools: async () => [{ name: "lookup", description: "Look up", inputSchema: { type: "object" } }],
        callTool: async (tool, args) =>
          tool === "fail" ? { isError: true, text: "nope" } : { isError: false, text: `${tool}:${JSON.stringify(args)}` },
        close: async () => {
          log.push(`close ${name}`);
        },
      };
      return connection;
    };
  }

  const servers = parseConfig({
    mcpServers: {
      linkedin: { command: "node", args: ["cli.js"] },
      docs: { command: "docs-mcp", stages: ["research"] },
    },
  }).mcpServers;

  it("connects lazily, once per env, and closes all", async () => {
    const log: string[] = [];
    const hub = new McpHub(servers, fakeConnect(log));
    expect(log).toEqual([]);
    await hub.call("linkedin", "create_post", { text: "hi" });
    await hub.call("linkedin", "auth_status", {});
    await hub.call("linkedin", "create_post", { text: "hi" }, { MCP_LINKEDIN_DRY_RUN: "true" });
    expect(log).toEqual(['connect linkedin {}', 'connect linkedin {"MCP_LINKEDIN_DRY_RUN":"true"}']);
    await hub.closeAll();
    expect(log.filter((l) => l.startsWith("close"))).toHaveLength(2);
  });

  it("exposes only servers enabled for a stage, with prefixed names", async () => {
    const hub = new McpHub(servers, fakeConnect([]));
    const tools = await hub.toolsForStage("research");
    expect(tools.map((t) => t.name)).toEqual(["docs__lookup"]);
    expect(await tools[0]!.execute({ q: 1 })).toBe('lookup:{"q":1}');
    expect(await hub.toolsForStage("write")).toEqual([]);
  });

  it("explains an unconfigured server", async () => {
    await expect(new McpHub({}).call("linkedin", "x", {})).rejects.toThrow(/not configured/);
  });
});

describe("connectStdio", () => {
  it("shows the server's stderr when it fails to start", async () => {
    const hub = new McpHub(
      parseConfig({ mcpServers: { broken: { command: process.execPath, args: ["-e", "process.stderr.write('missing LINKEDIN_CLIENT_ID'); process.exit(1)"] } } }).mcpServers,
    );
    await expect(hub.call("broken", "x", {})).rejects.toThrow(/missing LINKEDIN_CLIENT_ID/);
    await hub.closeAll();
  }, 20000);
});
