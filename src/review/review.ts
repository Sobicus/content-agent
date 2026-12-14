import type { Channel } from "../core/channels.js";
import type { Draft, DraftStore } from "../drafts/store.js";
import { addHistory } from "../drafts/store.js";
import type { McpHub } from "../mcp/hub.js";
import { regenerateDraft, reviseDraft, type PipelineDeps } from "../pipeline/run.js";
import { publishDraft, PublishBlockedError } from "../publish/publish.js";

/**
 * Human review, independent of the interface. The CLI implements ReviewGateway with a terminal prompt;
 * a Telegram bot (v2) can implement the same three methods with buttons.
 */
export type ReviewDecision =
  | { action: "publish"; dryRun: boolean; visibility?: "PUBLIC" | "CONNECTIONS"; force?: boolean }
  | { action: "revise"; instruction: string }
  | { action: "regenerate" }
  | { action: "postpone" }
  | { action: "reject" }
  | { action: "quit" };

export interface ReviewGateway {
  /** Show the post, sources, fact-check report and checks. */
  present(draft: Draft): Promise<void>;
  decide(draft: Draft): Promise<ReviewDecision>;
  /** Last explicit "yes" before anything goes live. Must default to no. */
  confirmPublish(draft: Draft, decision: Extract<ReviewDecision, { action: "publish" }>): Promise<boolean>;
  info(message: string): void;
}

export interface ReviewContext {
  deps: PipelineDeps;
  store: DraftStore;
  hub: McpHub;
  channel: Channel;
}

export type ReviewOutcome = "published" | "dry-run" | "postponed" | "rejected" | "left";

export async function reviewLoop(ctx: ReviewContext, draft: Draft, gateway: ReviewGateway): Promise<ReviewOutcome> {
  let current = draft;
  for (;;) {
    await gateway.present(current);
    const decision = await gateway.decide(current);
    switch (decision.action) {
      case "revise":
        gateway.info("Revising...");
        current = await reviseDraft(ctx.deps, current, decision.instruction);
        break;
      case "regenerate":
        gateway.info("Writing a new version...");
        current = await regenerateDraft(ctx.deps, current);
        break;
      case "postpone":
        current.status = "postponed";
        addHistory(current, "postponed");
        ctx.store.save(current);
        return "postponed";
      case "reject":
        current.status = "rejected";
        addHistory(current, "rejected");
        ctx.store.save(current);
        return "rejected";
      case "quit":
        return "left";
      case "publish": {
        const confirmed = await gateway.confirmPublish(current, decision);
        if (!confirmed) {
          gateway.info("Not published.");
          break;
        }
        try {
          current = await publishDraft(ctx.hub, ctx.store, ctx.channel, current, {
            confirmed: true,
            dryRun: decision.dryRun,
            ...(decision.force ? { force: true } : {}),
            ...(decision.visibility ? { args: { visibility: decision.visibility } } : {}),
          });
        } catch (error) {
          if (error instanceof PublishBlockedError) {
            gateway.info(error.message);
            break;
          }
          throw error;
        }
        if (decision.dryRun) {
          gateway.info("Dry run done: nothing was published.");
          return "dry-run";
        }
        gateway.info(`Published${current.published?.urn ? `: ${current.published.urn}` : ""}.`);
        return "published";
      }
    }
  }
}
