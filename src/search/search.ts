import { z } from "zod";
import type { AgentTool } from "../harness/loop.js";
import { hostOf, tierOf, type SourcePolicy } from "../core/sources.js";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchQuery {
  query: string;
  maxResults: number;
  includeDomains?: string[];
  excludeDomains?: string[];
}

/** Web search + page reading. Tavily now; Brave or others can implement the same interface. */
export interface SearchProvider {
  search(query: SearchQuery, signal?: AbortSignal): Promise<SearchResult[]>;
  fetchPage(url: string, signal?: AbortSignal): Promise<string>;
}

type FetchFn = typeof fetch;

export class TavilyProvider implements SearchProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: FetchFn = fetch,
    private readonly baseUrl = "https://api.tavily.com",
  ) {}

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const response = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Tavily ${path} failed: HTTP ${response.status} ${text.slice(0, 200)}`);
    }
    return response.json();
  }

  async search(q: SearchQuery, signal?: AbortSignal): Promise<SearchResult[]> {
    const data = (await this.post(
      "/search",
      {
        query: q.query,
        max_results: q.maxResults,
        search_depth: "advanced",
        ...(q.includeDomains?.length ? { include_domains: q.includeDomains } : {}),
        ...(q.excludeDomains?.length ? { exclude_domains: q.excludeDomains } : {}),
      },
      signal,
    )) as { results?: Array<{ title?: string; url?: string; content?: string }> };
    return (data.results ?? [])
      .filter((r) => r.url)
      .map((r) => ({ title: r.title ?? r.url!, url: r.url!, snippet: r.content ?? "" }));
  }

  async fetchPage(url: string, signal?: AbortSignal): Promise<string> {
    const data = (await this.post("/extract", { urls: [url] }, signal)) as {
      results?: Array<{ url?: string; raw_content?: string }>;
      failed_results?: Array<{ url?: string; error?: string }>;
    };
    const page = data.results?.[0]?.raw_content;
    if (page) return page;
    const failure = data.failed_results?.[0]?.error ?? "no content";
    throw new Error(`Could not read ${url}: ${failure}`);
  }
}

/** Plain HTTP fetch with naive HTML-to-text. Fallback when no search provider is configured. */
export async function fetchAsText(url: string, fetchFn: FetchFn = fetch, signal?: AbortSignal): Promise<string> {
  const response = await fetchFn(url, { headers: { "user-agent": "content-agent" }, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const html = await response.text();
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|pre|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const searchInput = z.object({
  query: z.string().min(2).describe("Search query in English, specific (include tool names and versions)."),
  scope: z
    .enum(["trusted", "any"])
    .default("trusted")
    .describe("trusted = only Tier 1/Tier 2 domains from the persona's sources.md; any = the whole web minus avoided domains."),
});

const fetchInput = z.object({
  url: z.url().describe("Absolute URL of a page found by web_search or cited in another page."),
});

export interface SearchToolsOptions {
  provider: SearchProvider | null;
  policy: SourcePolicy;
  maxResults: number;
  maxPageChars: number;
  fetchFn?: FetchFn;
}

function tierLabel(url: string, policy: SourcePolicy): string {
  const tier = tierOf(url, policy);
  return tier === null ? "avoid" : `tier ${tier}`;
}

/**
 * The two research tools the model sees. They apply the persona's source policy:
 * "trusted" searches only Tier 1/2 domains, avoided domains are never returned or fetched,
 * and every result is labelled with its tier so the model can weigh it.
 */
export function createSearchTools(options: SearchToolsOptions): AgentTool[] {
  const { provider, policy } = options;
  const trusted = [...policy.tier1, ...policy.tier2];
  const tools: AgentTool[] = [];

  if (provider) {
    tools.push({
      name: "web_search",
      description:
        "Search the web. Returns titles, URLs, short snippets and the trust tier of each source. " +
        "Start with scope 'trusted'; use 'any' only when trusted sources have nothing.",
      parameters: z.toJSONSchema(searchInput, { io: "input" }) as Record<string, unknown>,
      async execute(raw, signal) {
        const input = searchInput.parse(raw);
        const useTrusted = input.scope === "trusted" && trusted.length > 0;
        const results = await provider.search(
          {
            query: input.query,
            maxResults: options.maxResults,
            ...(useTrusted ? { includeDomains: trusted } : {}),
            ...(policy.avoid.length ? { excludeDomains: policy.avoid } : {}),
          },
          signal,
        );
        const visible = results.filter((r) => tierOf(r.url, policy) !== null);
        if (visible.length === 0) return useTrusted ? "No results in trusted sources. Try other words or scope 'any'." : "No results.";
        return visible
          .map((r, i) => `${i + 1}. [${tierLabel(r.url, policy)}] ${r.title}\n   ${r.url}\n   ${r.snippet.replace(/\s+/g, " ").slice(0, 500)}`)
          .join("\n\n");
      },
    });
  }

  tools.push({
    name: "web_fetch",
    description: "Read the text of a web page. Use it to check exact wording, numbers and versions in a source before relying on it.",
    parameters: z.toJSONSchema(fetchInput, { io: "input" }) as Record<string, unknown>,
    async execute(raw, signal) {
      const { url } = fetchInput.parse(raw);
      if (tierOf(url, policy) === null) return `Refused: ${hostOf(url)} is on the persona's avoid list. Find another source.`;
      const text = provider ? await provider.fetchPage(url, signal) : await fetchAsText(url, options.fetchFn, signal);
      const body = text.length > options.maxPageChars ? `${text.slice(0, options.maxPageChars)}\n[...page truncated]` : text;
      return `Source: ${url} [${tierLabel(url, policy)}]\n\n${body}`;
    },
  });

  return tools;
}
