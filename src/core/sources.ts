/**
 * sources.md tells the agent whom to trust. Three sections, matched by heading:
 *   ## Tier 1 ...   primary sources: official docs, specs, RFCs (facts are checked against these)
 *   ## Tier 2 ...   trusted people and engineering blogs
 *   ## Avoid ...    never cite
 * Domains are pulled out of each section; the full text also goes into prompts,
 * so people's names ("Martin Fowler") still guide the model.
 */
export type SourceTier = 1 | 2 | 3;

export interface SourcePolicy {
  tier1: string[];
  tier2: string[];
  avoid: string[];
  text: string;
}

const DOMAIN = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(\/[^\s,;)]*)?/gi;

export function parseSources(text: string): SourcePolicy {
  const policy: SourcePolicy = { tier1: [], tier2: [], avoid: [], text: text.trim() };
  let bucket: "tier1" | "tier2" | "avoid" | null = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      const title = (heading[1] ?? "").toLowerCase();
      if (/tier\s*1|primary/.test(title)) bucket = "tier1";
      else if (/tier\s*2|trusted/.test(title)) bucket = "tier2";
      else if (/avoid|block|never/.test(title)) bucket = "avoid";
      else bucket = null;
      continue;
    }
    if (!bucket) continue;
    for (const match of line.matchAll(DOMAIN)) {
      const host = normalizeHost(match[1] ?? "");
      if (host.includes(".") && !/\.(md|ts|js|json)$/.test(host) && !policy[bucket].includes(host)) policy[bucket].push(host);
    }
  }
  return policy;
}

export function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

export function hostOf(url: string): string | null {
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return null;
  }
}

function matches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** 1 = primary, 2 = trusted, 3 = everything else. Avoided hosts return null. */
export function tierOf(url: string, policy: SourcePolicy): SourceTier | null {
  const host = hostOf(url);
  if (!host) return 3;
  if (policy.avoid.some((d) => matches(host, d))) return null;
  if (policy.tier1.some((d) => matches(host, d))) return 1;
  if (policy.tier2.some((d) => matches(host, d))) return 2;
  return 3;
}
