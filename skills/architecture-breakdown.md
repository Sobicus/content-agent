---
name: architecture-breakdown
title: Architecture breakdown
description: Explains a design decision or compares options (Kafka vs RabbitMQ, cache strategies, monolith vs services) through trade-offs.
length: { min: 1200, max: 2800 }
hook: Frame the decision as a question teams actually argue about, and hint that the answer is "it depends on X".
checklist:
  - Names the criteria that decide (throughput, ordering, ops cost, team skills)
  - Each option gets its real strengths and real costs
  - At least one concrete scenario per option where it wins
  - Claims about guarantees (ordering, delivery, consistency) are checked against official docs
  - Ends with a decision rule, not "both are great"
---
Goal: the reader can make the decision for their own context.

Structure:
1. Hook: the decision and why it matters.
2. The 2-4 criteria that decide it.
3. Option A: what it is good at, what it costs.
4. Option B: same.
5. Decision rule: "Pick A when..., B when...". Optional: what we picked and why.

Avoid tables (they do not render on LinkedIn). Use short labelled lines instead:
"Ordering → Kafka: per partition. RabbitMQ: per queue, with caveats."
