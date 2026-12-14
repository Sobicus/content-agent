import { BUILTIN_CHANNELS_DIR, BUILTIN_SKILLS_DIR } from "./core/assets.js";
import { getChannel, loadChannels, type Channel } from "./core/channels.js";
import { loadConfig, maxStepsFor, type AppConfig, type Stage } from "./core/config.js";
import { homePaths, loadHomeEnv, resolveHome } from "./core/home.js";
import { loadPersona, type Persona } from "./core/persona.js";
import { loadSkills, type Skill } from "./core/skills.js";
import { DraftStore } from "./drafts/store.js";
import type { AgentTool, LoopEvent } from "./harness/loop.js";
import { createStageClient } from "./llm/aiSdk.js";
import type { LlmClient } from "./llm/types.js";
import { McpHub } from "./mcp/hub.js";
import type { PipelineDeps } from "./pipeline/run.js";
import { createSearchTools, TavilyProvider, type SearchProvider } from "./search/search.js";

/**
 * Wires the core together for one run: reads the home folder, builds the model clients,
 * tools and MCP hub. The CLI uses it today; a server (v2) can do the same.
 */
export interface AppOptions {
  home?: string;
  persona?: string;
  channel?: string;
  /** Replace the model factory (tests, evals with a fixed model). */
  llm?: (stage: Stage) => LlmClient;
  searchProvider?: SearchProvider | null;
  hub?: McpHub;
}

export interface App {
  home: string;
  config: AppConfig;
  persona: Persona;
  skills: Map<string, Skill>;
  channels: Map<string, Channel>;
  channel: Channel;
  store: DraftStore;
  hub: McpHub;
  deps(extra?: Partial<PipelineDeps> & { onEvent?: (stage: Stage, event: LoopEvent) => void }): PipelineDeps;
  close(): Promise<void>;
}

export function createApp(options: AppOptions = {}): App {
  const home = resolveHome(options.home);
  loadHomeEnv(home);
  const config = loadConfig(home);
  const persona = loadPersona(home, options.persona ?? config.defaultPersona);
  const skills = loadSkills(BUILTIN_SKILLS_DIR, persona.paths.skills);
  const channels = loadChannels([BUILTIN_CHANNELS_DIR, homePaths(home).channels]);
  const channel = getChannel(channels, options.channel ?? persona.style.meta.defaultChannel);
  const store = new DraftStore(persona.paths.drafts);
  const hub = options.hub ?? new McpHub(config.mcpServers);

  let provider: SearchProvider | null;
  if (options.searchProvider !== undefined) provider = options.searchProvider;
  else if (config.search.provider === "tavily") {
    const key = process.env[config.search.apiKeyEnv];
    provider = key ? new TavilyProvider(key) : null;
  } else provider = null;

  const searchTools = createSearchTools({
    provider,
    policy: persona.sources,
    maxResults: config.search.maxResults,
    maxPageChars: config.search.maxPageChars,
  });

  const clients = new Map<Stage, LlmClient>();
  const llm = (stage: Stage): LlmClient => {
    if (options.llm) return options.llm(stage);
    let client = clients.get(stage);
    if (!client) {
      client = createStageClient(config, stage);
      clients.set(stage, client);
    }
    return client;
  };

  const tools = async (stage: Stage): Promise<AgentTool[]> => {
    const own = stage === "research" || stage === "factcheck" ? searchTools : [];
    return [...own, ...(await hub.toolsForStage(stage))];
  };

  return {
    home,
    config,
    persona,
    skills,
    channels,
    channel,
    store,
    hub,
    deps: (extra = {}) => ({
      persona,
      channel,
      skills,
      store,
      llm,
      tools,
      maxSteps: (stage) => maxStepsFor(config, stage),
      ...extra,
    }),
    close: () => hub.closeAll(),
  };
}

export function searchConfigured(app: App): boolean {
  return app.config.search.provider === "tavily" && Boolean(process.env[app.config.search.apiKeyEnv]);
}
