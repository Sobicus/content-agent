---
name: pitfalls
title: Pitfalls
description: 'A common mistake the reader probably has ("you might have this"), why it hurts, and how to do it right. For anti-patterns and hidden traps.'
length: { min: 900, max: 2400 }
hook: Describe the mistake as the reader would recognise it in their own code ("If your NestJS service calls the DB inside a for-loop...").
checklist:
  - The reader can check in 1 minute whether they have the problem
  - Explains the mechanism, not just "it is bad"
  - Gives the correct approach with a short example
  - States the cost of the mistake (latency, money, data loss, on-call pain)
  - No shaming of the reader
---
Goal: the reader finds the problem in their own system and knows the fix.

Structure:
1. Hook: the recognisable mistake.
2. Why it happens: the reasonable intent behind it.
3. Why it hurts: the mechanism, with a number if sources give one.
4. How to fix: the better pattern, minimal code.
5. How to check: a quick test, query or metric.

2-3 related pitfalls in one post are fine if they share one theme; then use a numbered list.
