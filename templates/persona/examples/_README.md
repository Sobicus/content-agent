# Examples

Put your past posts here, one per file (`.md` or `.txt`). 5-15 posts is a good start.

- Export them from LinkedIn (Settings → Data privacy → Get a copy of your data → Shares) or copy them by hand.
- Optional frontmatter per file:

```yaml
---
title: Short title
kind: own          # own | inspiration (someone else's post: used for structure, never for voice)
best: true         # your strongest posts; preferred as few-shot examples
language: en       # en | ru
tags: [redis, caching]
---
```

Then run `content-agent style learn` to draft `style.md` from them.
Files starting with `_` (like this one) are ignored.
