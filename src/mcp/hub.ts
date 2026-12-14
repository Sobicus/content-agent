import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig, Stage } from "../core/config.js";
import type { AgentTool } from "../harness/loop.js";

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpCallResult {
  isError: boolean;
  text: string;
  structured?: unknown;
}

/** The part of an MCP connection the hub uses. Real one wraps the SDK Client; tests use a fake. */
export interface McpConnection {
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
  close(): Promise<void>;
}

export type ConnectFn = (name: string, config: McpServerConfig, extraEnv: Record<string, string>) => Promise<McpConnection>;

function pickEnv(names: string[], env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(names.flatMap((n) => (typeof env[n] === "string" ? [[n, env[n]]] : [])));
}

/**
 * Starts the server as a child process and talks MCP over stdio.
 * The child gets only the safe default environment (PATH, HOME...), the variables named in
 * passEnv (e.g. LINKEDIN_CLIENT_ID from the home .env) and the server's own env from config.
 * Other keys, like ANTHROPIC_API_KEY, are not leaked to third-party servers.
 */
export const connectStdio: ConnectFn = async (name, config, extraEnv) => {
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: { ...getDefaultEnvironment(), ...pickEnv(config.passEnv, process.env), ...config.env, ...extraEnv },
    ...(config.cwd ? { cwd: config.cwd } : {}),
    stderr: "pipe",
  });
  // Drain the server's stderr (an unread pipe can block a chatty server) and keep the tail for error messages.
  let stderrTail = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-2000);
  });
  const client = new Client({ name: "content-agent", version: "0.1.0" });
  try {
    await client.connect(transport as Transport);
  } catch (error) {
    const tail = stderrTail.trim() ? `\nServer output:\n${stderrTail.trim()}` : "";
    throw new Error(`Cannot start MCP server "${name}" (${config.command} ${config.args.join(" ")}): ${(error as Error).message}${tail}`);
  }
  return {
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((t) => ({
        name: t.name,
        ...(t.description ? { description: t.description } : {}),
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));
    },
    async callTool(tool, args) {
      const result = await client.callTool({ name: tool, arguments: args });
      const content = Array.isArray(result.content) ? result.content : [];
      const text = content
        .map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
        .join("\n");
      return {
        isError: result.isError === true,
        text,
        ...(result.structuredContent !== undefined ? { structured: result.structuredContent } : {}),
      };
    },
    close: () => client.close(),
  };
};

/**
 * Keeps MCP connections for one run. Servers start lazily on first use and are closed together.
 * Adding a server is one entry in config.mcpServers; nothing here is LinkedIn-specific.
 */
export class McpHub {
  private readonly connections = new Map<string, Promise<McpConnection>>();

  constructor(
    private readonly servers: Record<string, McpServerConfig>,
    private readonly connect: ConnectFn = connectStdio,
  ) {}

  has(server: string): boolean {
    return server in this.servers;
  }

  /** extraEnv is applied only when the server is first started (used for dry-run publishing). */
  connection(server: string, extraEnv: Record<string, string> = {}): Promise<McpConnection> {
    const config = this.servers[server];
    if (!config) {
      return Promise.reject(new Error(`MCP server "${server}" is not configured. Add it to mcpServers in config.json.`));
    }
    const key = `${server}|${JSON.stringify(extraEnv)}`;
    let connection = this.connections.get(key);
    if (!connection) {
      connection = this.connect(server, config, extraEnv);
      this.connections.set(key, connection);
      connection.catch(() => this.connections.delete(key));
    }
    return connection;
  }

  async call(server: string, tool: string, args: Record<string, unknown>, extraEnv: Record<string, string> = {}): Promise<McpCallResult> {
    const connection = await this.connection(server, extraEnv);
    return connection.callTool(tool, args);
  }

  /** MCP tools exposed to a pipeline stage (config: mcpServers.<name>.stages), named "<server>__<tool>". */
  async toolsForStage(stage: Stage): Promise<AgentTool[]> {
    const tools: AgentTool[] = [];
    for (const [server, config] of Object.entries(this.servers)) {
      if (!config.stages.includes(stage)) continue;
      const connection = await this.connection(server);
      for (const info of await connection.listTools()) {
        tools.push({
          name: `${server}__${info.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
          description: info.description ?? `${info.name} from MCP server ${server}`,
          parameters: info.inputSchema,
          async execute(input) {
            const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
            const result = await connection.callTool(info.name, args);
            if (result.isError) throw new Error(result.text || "MCP tool returned an error");
            return result.text;
          },
        });
      }
    }
    return tools;
  }

  async closeAll(): Promise<void> {
    const all = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(all.map(async (c) => (await c).close()));
  }
}
