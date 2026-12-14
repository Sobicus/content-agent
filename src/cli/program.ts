import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Command, Option } from "commander";
import { createApp, searchConfigured, type App, type AppOptions } from "../app.js";
import { EVAL_TOPICS_FILE, PACKAGE_ROOT } from "../core/assets.js";
import { loadConfig, type Stage } from "../core/config.js";
import { resolveHome } from "../core/home.js";
import { initHome } from "../core/init.js";
import { listPersonas, type Language } from "../core/persona.js";
import { DRAFT_STATUSES, type Draft } from "../drafts/store.js";
import { loadEvalTopics, runEvals } from "../evals/evals.js";
import type { LoopEvent } from "../harness/loop.js";
import { createStageClient } from "../llm/aiSdk.js";
import { createDrafts } from "../pipeline/run.js";
import { publishDraft } from "../publish/publish.js";
import { CliGateway, formatDraft } from "../review/cliGateway.js";
import { reviewLoop } from "../review/review.js";
import { learnStyle } from "../style/learn.js";

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  /** Interactive prompt; absent in non-interactive runs (then nothing is asked and nothing is published). */
  gateway?: () => CliGateway;
  /** Hook for tests: build the app with fakes. */
  appOptions?: Partial<AppOptions>;
}

function version(): string {
  return (JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { version: string }).version;
}

function shortJson(value: unknown, max = 90): string {
  const text = JSON.stringify(value) ?? "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function progress(io: CliIo, verbose: boolean) {
  return {
    onStage(stage: Stage, status: "start" | "done", detail?: string) {
      io.err(status === "start" ? `→ ${stage}…` : `  ✓ ${stage}${detail ? `: ${detail}` : ""}`);
    },
    onEvent(stage: Stage, event: LoopEvent) {
      if (event.type === "step" && event.toolCalls.length) {
        for (const call of event.toolCalls) io.err(`    ${call.name} ${shortJson(call.input)}`);
      } else if (event.type === "tool-result" && (verbose || event.isError)) {
        io.err(`    ${event.isError ? "✘" : "·"} ${event.call.name} (${event.ms} ms)${verbose ? `: ${event.output.slice(0, 200).replace(/\s+/g, " ")}` : `: ${event.output.slice(0, 200)}`}`);
      } else if (event.type === "step-limit") {
        io.err(`    ${stage}: step limit (${event.maxSteps}) reached, finishing with what it has`);
      }
    },
  };
}

function languages(value: string | undefined): Language[] | undefined {
  if (!value) return undefined;
  if (value === "both") return ["en", "ru"];
  if (value === "en" || value === "ru") return [value];
  throw new Error(`--lang must be en, ru or both (got "${value}")`);
}

function draftLine(d: Draft): string {
  const failed = d.checks.filter((c) => !c.ok && c.severity === "error").length;
  return `${d.id.padEnd(48)} ${d.status.padEnd(10)} ${d.brief.skill.padEnd(22)} ${String([...d.post].length).padStart(4)} ch${failed ? `  ✘${failed}` : ""}`;
}

export function buildProgram(io: CliIo): Command {
  const program = new Command();
  program
    .name("content-agent")
    .description("Turns a topic into a fact-checked post written in your voice. Nothing is published without your explicit yes.")
    .version(version())
    .option("--home <dir>", "agent home folder (default: $CONTENT_AGENT_HOME or ~/.content-agent)")
    .option("--persona <name>", "persona to write as (default: config.defaultPersona)")
    .showHelpAfterError()
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) });

  const globals = () => program.opts<{ home?: string; persona?: string }>();
  const open = (extra: Partial<AppOptions> = {}): App =>
    createApp({
      ...(globals().home ? { home: globals().home } : {}),
      ...(globals().persona ? { persona: globals().persona } : {}),
      ...io.appOptions,
      ...extra,
    });

  async function withApp<T>(extra: Partial<AppOptions>, work: (app: App) => Promise<T>): Promise<T> {
    const app = open(extra);
    try {
      return await work(app);
    } finally {
      await app.close();
    }
  }

  program
    .command("init")
    .description("create the agent home: config.json, .env and a persona from the template")
    .action(() => {
      const home = resolveHome(globals().home);
      const persona = globals().persona ?? (loadConfig(home).defaultPersona || "default");
      const result = initHome(home, persona);
      io.out(`Agent home: ${home}`);
      for (const f of result.created) io.out(`  created ${f}`);
      if (result.skipped.length) io.out(`  kept ${result.skipped.length} existing file(s)`);
      io.out(
        [
          "",
          "Next steps:",
          `  1. Put your keys into ${join(home, ".env")} (ANTHROPIC_API_KEY, TAVILY_API_KEY).`,
          `  2. Describe yourself in personas/${persona}/profile.md, sources.md and style.md (the template is a fictional person).`,
          `  3. Add your past posts to personas/${persona}/examples/ and run: content-agent style learn`,
          "  4. Point mcpServers.linkedin in config.json to your mcp-linkedin dist/cli.js.",
          '  5. content-agent draft "your topic"',
        ].join("\n"),
      );
    });

  program
    .command("personas")
    .description("list personas in the agent home")
    .action(() => {
      const home = resolveHome(globals().home);
      const config = loadConfig(home);
      const names = listPersonas(join(home, "personas"));
      if (!names.length) io.out("No personas yet. Run: content-agent init");
      for (const n of names) io.out(`${n}${n === config.defaultPersona ? "  (default)" : ""}`);
    });

  program
    .command("skills")
    .description("list post formats available to the persona")
    .action(() => {
      const app = open();
      for (const s of app.skills.values()) io.out(`${s.name.padEnd(24)} ${s.source === "persona" ? "(yours) " : ""}${s.description}`);
    });

  const style = program.command("style").description("work with the persona's voice");
  style
    .command("learn")
    .description("draft style.md from your own posts in examples/ (the old file is backed up)")
    .action(async () => {
      const app = open();
      io.err(`Reading ${app.persona.examples.filter((e) => e.kind === "own").length} post(s)…`);
      const result = await learnStyle(createStageClient(app.config, "style"), app.persona);
      io.out(`Wrote ${result.file}${result.backup ? `\nBackup: ${result.backup}` : ""}`);
      io.out("Read it and edit anything that does not sound like you.");
    });

  program
    .command("draft")
    .description("research, write, fact-check and edit a post, then open the review")
    .argument("<topic...>", "what the post is about")
    .option("-s, --skill <name>", "post format (default: the agent picks one)")
    .option("-a, --angle <text>", "your angle or personal experience to build on")
    .option("-l, --lang <lang>", "en, ru or both (default: style.md)")
    .option("-c, --channel <name>", "channel (default: style.md defaultChannel)")
    .option("--no-questions", "do not ask clarifying questions")
    .option("--no-review", "save the draft and exit without the review prompt")
    .option("-v, --verbose", "show tool outputs")
    .action(async (topicParts: string[], opts: { skill?: string; angle?: string; lang?: string; channel?: string; questions: boolean; review: boolean; verbose?: boolean }) => {
      const topic = topicParts.join(" ");
      const langs = languages(opts.lang);
      await withApp(opts.channel ? { channel: opts.channel } : {}, async (app) => {
        if (!searchConfigured(app)) io.err(`! No search key (${app.config.search.apiKeyEnv}): research can only read pages, not search.`);
        const gateway = io.gateway?.();
        try {
          const deps = app.deps({
            ...progress(io, Boolean(opts.verbose)),
            ...(gateway && opts.questions ? { ask: (q: string[]) => gateway.answerQuestions(q) } : {}),
          });
          const drafts = await createDrafts(deps, {
            topic,
            ...(opts.skill ? { skill: opts.skill } : {}),
            ...(opts.angle ? { angle: opts.angle } : {}),
            ...(langs ? { languages: langs } : {}),
          });
          for (const d of drafts) io.err(`Saved ${app.store.path(d.id)}`);
          if (!gateway || !opts.review) {
            for (const d of drafts) io.out(formatDraft(d));
            io.out(`\nReview with: content-agent review ${drafts[0]!.id}`);
            return;
          }
          for (const d of drafts) {
            const outcome = await reviewLoop({ deps, store: app.store, hub: app.hub, channel: app.channel }, d, gateway);
            io.err(`${d.id}: ${outcome}`);
          }
        } finally {
          gateway?.close();
        }
      });
    });

  program
    .command("review")
    .description("show a draft and decide: publish, revise, new version, later or reject")
    .argument("<id>", "draft id or a unique part of it")
    .option("-v, --verbose", "show tool outputs")
    .action(async (id: string, opts: { verbose?: boolean }) => {
      await withApp({}, async (app) => {
        const draft = app.store.resolve(id);
        const gateway = io.gateway?.();
        if (!gateway) {
          io.out(formatDraft(draft));
          return;
        }
        try {
          const channel = app.channels.get(draft.channel) ?? app.channel;
          const deps = app.deps({ ...progress(io, Boolean(opts.verbose)), channel });
          const outcome = await reviewLoop({ deps, store: app.store, hub: app.hub, channel }, draft, gateway);
          io.err(`${draft.id}: ${outcome}`);
        } finally {
          gateway.close();
        }
      });
    });

  program
    .command("publish")
    .description("publish a draft (asks you to type \"publish\" first)")
    .argument("<id>", "draft id or a unique part of it")
    .option("--dry-run", "let the server simulate the request; nothing goes live")
    .addOption(new Option("--visibility <who>", "who can see the post").choices(["PUBLIC", "CONNECTIONS"]))
    .option("--force", "publish even if blocking checks failed")
    .action(async (id: string, opts: { dryRun?: boolean; visibility?: "PUBLIC" | "CONNECTIONS"; force?: boolean }) => {
      await withApp({}, async (app) => {
        const draft = app.store.resolve(id);
        const channel = app.channels.get(draft.channel) ?? app.channel;
        const gateway = io.gateway?.();
        if (!gateway) throw new Error("Publishing needs an interactive terminal to confirm.");
        try {
          io.out(formatDraft(draft));
          const decision = { action: "publish" as const, dryRun: Boolean(opts.dryRun), ...(opts.visibility ? { visibility: opts.visibility } : {}) };
          if (!(await gateway.confirmPublish(draft, decision))) {
            io.out("Not published.");
            return;
          }
          const after = await publishDraft(app.hub, app.store, channel, draft, {
            confirmed: true,
            dryRun: decision.dryRun,
            ...(opts.force ? { force: true } : {}),
            ...(opts.visibility ? { args: { visibility: opts.visibility } } : {}),
          });
          io.out(decision.dryRun ? "Dry run done: nothing was published." : `Published${after.published?.urn ? `: ${after.published.urn}` : ""}.`);
        } finally {
          gateway.close();
        }
      });
    });

  program
    .command("list")
    .description("list drafts of the persona")
    .addOption(new Option("--status <status>", "only this status").choices([...DRAFT_STATUSES]))
    .action((opts: { status?: string }) => {
      const app = open();
      const drafts = app.store.list().filter((d) => !opts.status || d.status === opts.status);
      if (!drafts.length) io.out("No drafts.");
      for (const d of drafts) io.out(draftLine(d));
    });

  program
    .command("show")
    .description("print a draft with its fact-check report")
    .argument("<id>", "draft id or a unique part of it")
    .action((id: string) => {
      io.out(formatDraft(open().store.resolve(id)));
    });

  program
    .command("eval")
    .description("run the pipeline on a set of topics and score the drafts (costs tokens)")
    .option("--topics <file>", "JSON file with [{topic, skill?, angle?}]", EVAL_TOPICS_FILE)
    .option("--limit <n>", "only the first n topics", (v) => Number.parseInt(v, 10))
    .action(async (opts: { topics: string; limit?: number }) => {
      await withApp({}, async (app) => {
        const topics = loadEvalTopics(opts.topics).slice(0, opts.limit ?? Infinity);
        io.err(`Running ${topics.length} topic(s) with persona "${app.persona.name}". This calls the model for real.`);
        const report = await runEvals(app.deps(progress(io, false)), topics, join(app.home, "evals"), (i, t, s) => {
          io.out(`${String(i + 1).padStart(2)}. ${s.passed ? "PASS" : "FAIL"} ${t.topic}${s.error ? `  (${s.error})` : `  ${s.length} ch, ${s.trustedSources} trusted sources`}`);
        });
        io.out(`\nPass rate: ${(report.passRate * 100).toFixed(0)}%`);
        for (const [id, rate] of Object.entries(report.checkPassRate)) io.out(`  ${id.padEnd(26)} ${(rate * 100).toFixed(0)}%`);
        io.out(`Tokens: ${report.usage.inputTokens} in / ${report.usage.outputTokens} out\nReport: ${report.file}`);
      });
    });

  return program;
}
