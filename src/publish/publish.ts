import type { Channel } from "../core/channels.js";
import { addHistory, type Draft, type DraftStore } from "../drafts/store.js";
import type { McpHub } from "../mcp/hub.js";
import { hasErrors } from "../pipeline/checks.js";

export interface PublishOptions {
  /** Must be true: set only after the author explicitly said yes. There is no default. */
  confirmed: boolean;
  /** Ask the server to simulate (e.g. MCP_LINKEDIN_DRY_RUN=true): nothing goes live. */
  dryRun: boolean;
  /** Publish even when blocking checks failed (the author saw them and decided). */
  force?: boolean;
  /** Overrides of the channel's fixed arguments, e.g. { visibility: "CONNECTIONS" }. */
  args?: Record<string, unknown>;
  now?: Date;
}

export class PublishBlockedError extends Error {}

/**
 * Publishes one draft through the channel's MCP server (for LinkedIn: mcp-linkedin create_post).
 * Guard rails: explicit confirmation, no double publishing, blocking checks stop it unless forced.
 */
export async function publishDraft(hub: McpHub, store: DraftStore, channel: Channel, draft: Draft, options: PublishOptions): Promise<Draft> {
  if (!options.confirmed) throw new PublishBlockedError("Publishing needs an explicit confirmation from the author.");
  if (!channel.publish) throw new PublishBlockedError(`Channel "${channel.name}" has no publish settings.`);
  if (draft.status === "published" && !options.dryRun) throw new PublishBlockedError(`Draft ${draft.id} is already published.`);
  if (draft.channel !== channel.name) throw new PublishBlockedError(`Draft ${draft.id} was written for "${draft.channel}", not "${channel.name}".`);
  if ([...draft.post].length > channel.maxLength) {
    throw new PublishBlockedError(`Post is ${[...draft.post].length} characters; ${channel.name} allows ${channel.maxLength}.`);
  }
  if (hasErrors(draft.checks) && !options.force) {
    throw new PublishBlockedError("Blocking checks failed (see the report). Revise the draft or publish with --force.");
  }

  const { server, tool, textArg, args, dryRunEnv } = channel.publish;
  if (options.dryRun && !dryRunEnv) throw new PublishBlockedError(`Channel "${channel.name}" does not support dry runs.`);
  const extraEnv: Record<string, string> = options.dryRun && dryRunEnv ? { [dryRunEnv]: "true" } : {};
  const result = await hub.call(server, tool, { ...args, ...options.args, [textArg]: draft.post }, extraEnv);
  if (result.isError) throw new Error(`Publishing failed: ${result.text}`);

  const urn = /urn:li:(?:share|ugcPost):\d+/.exec(result.text)?.[0];
  const at = (options.now ?? new Date()).toISOString();
  if (options.dryRun) {
    addHistory(draft, "dry-run", undefined, options.now);
  } else {
    draft.status = "published";
    draft.published = { at, dryRun: false, response: result.text, ...(urn ? { urn } : {}) };
    addHistory(draft, "published", urn, options.now);
  }
  store.save(draft);
  return draft;
}
