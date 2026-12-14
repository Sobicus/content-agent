# content-agent

An open-source agent that turns a topic into a **fact-checked LinkedIn post written in your own voice**.

You give it a topic. It researches trusted sources, writes a draft the way you write, checks every technical claim against those sources, edits the result, and shows you the post with its sources and a fact-check report. **Nothing is published until you explicitly say yes.**

The code is public; your profile, voice, examples, drafts and keys stay on your machine.

```text
topic ─► brief ─► research ─► plan ─► write ─► fact-check ─► edit ─► your review ─► publish
          │          │                  │           │           │          │
     clarifying   web search      your voice   claim → source  checks   publish / revise /
     questions    + page reads    + examples    → status       + polish  new version / later
```

## Why

- **Technically accurate.** Research prefers official docs, specs and the authors of a technology. Every claim in the draft gets a status: supported, partly, unsupported, contradicted, opinion or personal. Unverified claims are removed or flagged.
- **Your voice.** A `style.md` (written by you or learned from your past posts) and your best posts as examples go into every draft.
- **No made-up experience.** Personal stories come only from what you wrote in your profile or told the agent.
- **Transparent.** The agent loop is ~100 lines of readable TypeScript ([src/harness/loop.ts](src/harness/loop.ts)). Every stage is a plain function. You can see each tool call as it happens.

## How it works

An agent here is: **a language model + instructions + tools + a loop**. No model is trained.

1. **Instructions** come from your files: profile, style, sources, examples, the post format (skill) and the channel rules ([src/pipeline/prompts.ts](src/pipeline/prompts.ts)).
2. **Tools**: `web_search` and `web_fetch` (Tavily), plus any MCP server you connect.
3. **The loop** ([runAgentLoop](src/harness/loop.ts)): send the conversation and tool list to the model → if it asks for tools, run them and send back the results → repeat until it answers with text, or a step limit is reached.
4. **The pipeline** ([src/pipeline/stages.ts](src/pipeline/stages.ts)) runs six stages, each with its own prompt, tools and validated output:

| Stage | Tools | Output |
|---|---|---|
| brief | – | format, audience, angle, questions to you if the topic is thin |
| research | web_search, web_fetch | sources (with trust tier) and findings |
| plan | – | hook, points, takeaway |
| write | – | the post, in your voice |
| fact-check | web_search, web_fetch | claim → source → status, fixed post |
| edit | – | polished post + deterministic checks |

Deterministic checks (no model involved) cover length, hook, banned/cliché phrases, Markdown that LinkedIn would show raw, hashtag count and unverified claims.

Publishing goes through [mcp-linkedin](https://github.com/Sobicus/mcp-linkedin), an MCP server for the official LinkedIn API. content-agent is an MCP **client**; it contains no LinkedIn code.

## Requirements

- Node.js 22+
- An LLM: [Anthropic API key](https://console.anthropic.com/) (default), or a local model via Ollama, or any OpenAI-compatible server
- A [Tavily](https://tavily.com) key for web search (free tier is enough for regular posting). Without it, the agent can still read pages but not search.
- For publishing: [mcp-linkedin](https://github.com/Sobicus/mcp-linkedin), built and signed in

## Setup

```bash
git clone https://github.com/Sobicus/content-agent.git
cd content-agent
npm install
npm run build
npm link            # optional: makes `content-agent` available everywhere

content-agent init  # creates ~/.content-agent
```

`init` creates your **agent home** (default `~/.content-agent`, override with `--home` or `CONTENT_AGENT_HOME`). It is never part of the repository:

```text
~/.content-agent/
  config.json            models, search, MCP servers
  .env                   your keys (you fill them in)
  channels/              optional overrides of built-in channels
  personas/
    default/
      profile.md         who you are, your stack, audience, content pillars, off-limits topics
      style.md           your voice (frontmatter settings + free text)
      sources.md         whom to trust: Tier 1, Tier 2, Avoid
      examples/          your past posts (few-shot examples, input for `style learn`)
      skills/            your own post formats, or overrides of built-in ones
      drafts/            drafts, sources and fact-check reports
```

The persona template describes a **fictional** person (a data engineer). Replace it with your own facts:

1. Put your keys into `~/.content-agent/.env`.
2. Fill in `profile.md`. Be concrete; the agent never invents experience you did not write down.
3. Fill in `sources.md` with the docs, people and blogs you trust in your field.
4. Add 5–15 of your posts to `examples/` (LinkedIn: Settings → Data privacy → Get a copy of your data → Shares). Mark your strongest ones with `best: true`.
5. Run `content-agent style learn` to draft `style.md` from your posts, then edit it.

Several personas (for example, your own account and a company page) live side by side: `content-agent --persona company draft "..."`.

### Connect mcp-linkedin

In `config.json`:

```json
"mcpServers": {
  "linkedin": {
    "command": "node",
    "args": ["/absolute/path/to/mcp-linkedin/dist/cli.js"],
    "passEnv": ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"]
  }
}
```

Only the variables listed in `passEnv` (plus a safe default set like `PATH`) reach the server; your LLM and search keys do not.

## Usage

```bash
content-agent draft "Cache stampede in Redis and how to prevent it"
content-agent draft "Kafka vs RabbitMQ for order processing" --skill architecture-breakdown
content-agent draft "Our Postgres migration" --angle "We moved 2 TB with 5 minutes of downtime using logical replication"
content-agent draft "Graceful shutdown in NestJS" --lang both     # an English and a Russian post

content-agent list                    # drafts and their status
content-agent show redis              # post + fact-check + sources (any unique part of the id works)
content-agent review redis            # publish / revise / new version / later / reject
content-agent publish redis --dry-run # mcp-linkedin simulates the request; nothing goes live
content-agent publish redis --visibility CONNECTIONS

content-agent skills                  # available post formats
content-agent style learn             # (re)generate style.md from examples/
content-agent eval --limit 3          # score the pipeline on sample topics (costs tokens)
```

In review you can type `r make it shorter` or `r add an example with Redis` to revise. Publishing asks you to type `publish`. Drafts with failed blocking checks (for example unverified claims) need an extra confirmation.

## Post formats (skills)

Built-in: `how-to`, `war-story`, `pitfalls`, `myth-vs-reality`, `architecture-breakdown`, `lessons-learned`. The agent picks one for your topic unless you pass `--skill`.

A skill is one Markdown file. To add one, drop a file into `personas/<name>/skills/`; to change a built-in one, use the same `name`:

```markdown
---
name: tool-review
title: Tool review
description: Honest review of a tool after real use in production.
length: { min: 900, max: 2200 }
hook: Start with the verdict in one sentence.
checklist:
  - States how long and where the tool was used
  - Lists at least one real downside
  - Ends with who should and should not use it
---
Structure:
1. Verdict
2. Context: team, scale, how long
3. What worked, what did not
4. Who should use it
```

`description` is what the agent reads when choosing a format; the checklist is used by the editor; the body is the structure guide.

## Channels

A channel is a Markdown file with limits, format rules and how to publish ([channels/linkedin.md](channels/linkedin.md)). Put a file with the same `name` into `~/.content-agent/channels/` to override it. Another network means a new channel file plus an MCP server that can publish there; the pipeline does not change.

## Models

```json
"llm": {
  "providers": {
    "anthropic": { "type": "anthropic", "apiKeyEnv": "ANTHROPIC_API_KEY" },
    "ollama": { "type": "ollama", "baseURL": "http://localhost:11434/api" },
    "local": { "type": "openai-compatible", "baseURL": "http://localhost:1234/v1" }
  },
  "default": { "provider": "anthropic", "model": "claude-opus-5-5" },
  "stages": {
    "write": { "provider": "ollama", "model": "llama3.3" }
  }
}
```

Each stage can use its own model. Research and fact-check rely on reliable tool use; smaller local models are noticeably weaker there.

Extra MCP tools for research (for example a docs server) are one entry in `mcpServers` with `"stages": ["research", "factcheck"]`.

## Evals

`content-agent eval` runs the real pipeline on [evals/topics.json](evals/topics.json) (or `--topics your-file.json`) and reports the pass rate per check: length, hook, banned phrases, plain text, hashtags, verified claims, trusted sources. Use it after changing prompts, models or your style files. Drafts go to `~/.content-agent/evals/`, not to your drafts.

## Development

```bash
npm run typecheck
npm test            # unit tests with a scripted fake model and fake MCP servers, no network
npm run build
```

The core (`src/` except `src/cli`) does not depend on the terminal. The CLI implements the `ReviewGateway` interface; a server or chat bot can implement the same interface.

Roadmap: a NestJS service on top of the same core with a Telegram bot for approving drafts and scheduled publishing.

## Safety

- Nothing is published without an explicit confirmation: in review you type `publish`. `publish` refuses to run without an interactive terminal.
- `--dry-run` uses mcp-linkedin's dry-run mode: the request is built but not sent.
- Keys live only in your agent home `.env` and are never printed.

## License

MIT
