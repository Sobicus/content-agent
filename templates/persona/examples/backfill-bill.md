---
title: The backfill that doubled our bill
kind: own          # own = written by you (voice). inspiration = someone else's post (structure only)
best: true         # best posts are preferred as few-shot examples
language: en
tags: [snowflake, cost, backfill]
---
One backfill doubled our Snowflake bill for the month.

It ran at 3 AM, nobody was watching, and it did exactly what we asked it to do.

What happened:
→ A dbt incremental model lost its state after a schema change
→ The fallback was a full refresh over 4 years of events
→ The warehouse was sized XL "just for this job" and never scaled back

What we changed:
1. Full refreshes need a flag and a ticket. No silent fallbacks.
2. Every warehouse has an auto-suspend of 60 seconds.
3. A daily cost check posts the top 5 queries to Slack.

The fix took two days. The lesson took one invoice.

If you run dbt incremental models: what happens today when their state is gone?

#dataengineering #dbt #snowflake
