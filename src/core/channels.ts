import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseFrontmatter } from "./frontmatter.js";

/**
 * A channel is where a post goes: its limits, its format rules and how to publish.
 * Defined by a markdown file (channels/<name>.md): frontmatter for the machine, body for the model.
 */
const channelMetaSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  maxLength: z.number().int().positive(),
  publish: z
    .object({
      /** Key in config.mcpServers. */
      server: z.string(),
      tool: z.string(),
      /** Argument that receives the post text. */
      textArg: z.string().default("text"),
      /** Extra fixed arguments, e.g. { visibility: "PUBLIC" }. */
      args: z.record(z.string(), z.unknown()).default({}),
      /** Env var that makes the server simulate publishing (used by --dry-run). */
      dryRunEnv: z.string().optional(),
    })
    .optional(),
});

export interface Channel {
  name: string;
  title: string;
  maxLength: number;
  publish?: z.infer<typeof channelMetaSchema>["publish"];
  rules: string;
  file: string;
}

export function parseChannel(text: string, file: string): Channel {
  const { data, body } = parseFrontmatter(text);
  const parsed = channelMetaSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid channel ${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const meta = parsed.data;
  return {
    name: meta.name,
    title: meta.title ?? meta.name,
    maxLength: meta.maxLength,
    ...(meta.publish ? { publish: meta.publish } : {}),
    rules: body,
    file,
  };
}

/** Later directories override earlier ones by channel name. */
export function loadChannels(dirs: string[]): Map<string, Channel> {
  const channels = new Map<string, Channel>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
      const file = join(dir, f);
      const channel = parseChannel(readFileSync(file, "utf8"), file);
      channels.set(channel.name, channel);
    }
  }
  return channels;
}

export function getChannel(channels: Map<string, Channel>, name: string): Channel {
  const channel = channels.get(name);
  if (!channel) throw new Error(`Unknown channel "${name}". Available: ${[...channels.keys()].join(", ") || "none"}.`);
  return channel;
}
