---
description: Draft a read-only multi-department sub-harness architecture blueprint (engineering, product, marketing, finance, compliance) with isolated boundaries, scoped sub-agent roles, and memory feedback loops.
---
Analyze the active repository layout and draft a clean, read-only **Multi-Department Sub-Harness Blueprint** directly in your response (do not modify workspace files automatically; present the proposed design for human review and approval):

1. Identify the departments relevant to the project (defaulting to `engineering`, `product`, `marketing`, `finance`, and `compliance`, or custom departments provided by the user).
2. For each department, specify:
   - **Scoped Mission & Measurable Goals**
   - **Allowed vs. Denied File Boundaries** (ensuring non-engineering departments including `product` remain read-only on production source code and database migrations, and every department blocks secret and environment files)
   - **Scoped Sub-Agent Role Definition** (mapping each department to a dedicated specialist persona with least-privilege read/edit capabilities and a lean coordinator routing contract under 1 KB)
   - **Human Approval Gates** (for example, production releases, pricing changes, external spend, public announcements, or policy updates)
   - **Lean Context Router Budget** (keeping each department's context overview strictly under 2 KB so prompt-cache hit rates stay high)
   - **Outcome-to-Memory Feedback & Delegation Evidence** (logging real post-initialization task title, pass/fail/blocked status, metric delta, lesson learned, and next guardrail into an append-only department log so subsequent runs compound institutional knowledge and prove active delegation)
3. Include a concise Mermaid `flowchart LR` diagram showing coordinator routing, cross-department handoffs, and independent evaluator review gates.
