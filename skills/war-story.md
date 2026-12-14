---
name: war-story
title: War story
description: "A real problem from the author's experience - symptom, investigation, fix, lesson. Needs the author's own story or details."
length: { min: 1000, max: 2600 }
hook: Open with the symptom or the stakes ("Our p99 went from 80 ms to 4 s on a Tuesday"). Concrete numbers beat adjectives.
checklist:
  - Uses only facts the author gave; no invented incidents, numbers or names
  - Clear timeline - symptom, wrong guesses, real cause, fix
  - Shows at least one wrong hypothesis (it makes the story honest)
  - The root cause is explained simply enough for a mid-level engineer
  - Ends with a lesson the reader can apply to their own system
---
Goal: the reader learns from a mistake without paying for it.

Structure:
1. Hook: the symptom and the stakes.
2. What we thought it was (and why it was not).
3. How we found the real cause: the tool, query or log line that gave it away.
4. The fix, briefly. Code only if it is the point.
5. The lesson, generalised: "If you run X, check Y."

If the brief has no personal details, ask for them instead of making them up.
Technical claims about how a tool behaves still need sources; the story itself comes from the author.
