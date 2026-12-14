---
name: linkedin
title: LinkedIn post
maxLength: 3000
publish:
  server: linkedin
  tool: create_post
  textArg: text
  args:
    visibility: PUBLIC
  dryRunEnv: MCP_LINKEDIN_DRY_RUN
---
LinkedIn feed post (not an Article).

- Hard limit: 3000 characters including spaces, hashtags and line breaks.
- Only the first 2-3 lines (about 200 characters) show before "...see more". The hook must work there on its own.
- Plain text only. No Markdown: no **bold**, no # headings, no tables, no links in Markdown form. Line breaks and blank lines are fine.
- Code is shown as plain text. Keep snippets to a few short lines; indent with spaces.
- Short paragraphs of 1-3 lines read best on mobile.
- Hashtags go at the very end, on their own line.
- A link in the text is allowed; put the best source at the end, not in the hook.
