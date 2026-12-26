---
description: Draft a read-only multi-department sub-harness architecture blueprint (engineering, marketing, finance, compliance) with isolated boundaries and memory feedback loops.
---
Analyze the active repository layout and draft a clean, read-only **Multi-Department Sub-Harness Blueprint** directly in your response (do not modify workspace files automatically; present the proposed design for human review and approval):

1. Identify the departments relevant to the project (defaulting to `engineering`, `marketing`, `finance`, and `compliance`, or custom departments provided by the user).
2. For each department, specify:
   - **Scoped Mission & Measurable Goals**
   - **Allowed vs. Denied File Boundaries** (ensuring non-engineering departments remain read-only on production source code and database migrations, and every department blocks secret/environment files)
   - **Human Approval Gates** (for example, production releases, external spend, public announcements, or policy updates)
   - **Lean Context Router Budget** (keeping each department's context overview strictly under 2 KB so prompt-cache hit rates stay high)
   - **Outcome-to-Memory Feedback Schema** (logging task title, pass/fail/blocked status, metric delta, lesson learned, and next guardrail into an append-only department log so subsequent runs compound institutional knowledge)
3. Include a concise Mermaid `flowchart LR` diagram showing cross-department handoffs and independent evaluator review gates.
