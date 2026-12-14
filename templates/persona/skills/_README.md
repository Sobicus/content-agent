# Your own skills (post formats)

Drop a `.md` file here to add a post format, or to override a built-in one by using the same `name`.
No code needed. See the built-in skills in the content-agent repository (`skills/`) for full examples.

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
3. What worked
4. What did not
5. Who should use it
```

Files starting with `_` (like this one) are ignored.
