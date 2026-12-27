---
description: Draft a read-only multi-department or C-Suite sub-harness architecture blueprint (optional ceo plus engineering, product, marketing, finance, compliance) with explicit Human Gate boundaries, Proactive Board Proposals, CDRs, and read-only HANDOFF_WRITE_REQUEST persistence.
---
Analyze the active repository layout and draft a clean, read-only **Multi-Department / C-Suite Sub-Harness Blueprint** directly in your response (do not modify workspace files automatically; present the proposed design for human review and approval):

1. **Select Operational Mode & Departments:** Support either the default 5-department operational mode (`engineering`, `product`, `marketing`, `finance`, `compliance`) or the opt-in **6-department C-Suite preset** (`--preset c-suite`, adding `ceo` for cross-department alignment, idle-department activation, and Proactive Board Proposals), or custom departments provided by the user.
2. **Specify Each Department Sub-Harness:** For each department, define:
   - **Scoped Mission & Measurable Goals**
   - **Allowed vs. Denied File Boundaries** (ensuring non-engineering departments including `ceo` and `product` remain read-only on production source code and database migrations, and every department blocks secret and environment files)
   - **Scoped Sub-Agent Role Definition** (mapping each department to a dedicated specialist persona with least-privilege read/edit capabilities and a lean coordinator routing contract strictly under 1 KB)
   - **Human Approval Gates** (for example, production releases, pricing changes, external spend, public announcements, or policy updates)
   - **Lean Context Router Budget** (keeping each department's context overview strictly under 2 KB so prompt-cache hit rates stay high)
   - **Outcome-to-Memory Feedback & Delegation Evidence** (logging real post-initialization task title, pass/fail/blocked status, metric delta, lesson learned, and next guardrail into an append-only department log so subsequent runs compound institutional knowledge and prove active delegation)
   - **Read-Only Persistence Handoff (`HANDOFF_WRITE_REQUEST`):** For strict read-only or non-shell evaluators (`compliance`, `finance`, or advisors without shell execution), specify returning a structured `HANDOFF_WRITE_REQUEST` JSON object (`department`, `agentId`, `memoryEntry`) so the Coordinator validates and appends outcomes to the department's append-only JSONL memory log under `.harness/subharnesses/<dept>/` without hitting a read-only persistence deadlock.
   - **Proactive Board Proposal & Change Decision Record (CDR) Protocol (when `ceo` is included):** Define the 1-page Board Proposal format (using the executive proposal template under `docs/executive/` and storing proposals under `docs/executive/proposals/`), cross-department sign-offs, zero-spend sprint scope versus Human Gate asks, 14-day and 30-day kill criteria, idle-department utilization rules, three clickable human decision options, and a Change Decision Record (CDR) log entry.
3. **Define "What Doesn't Fit" & the Human Gate Matrix:** Explicitly separate:
   - **Non-Delegable Human Gate Actions (NO agent may execute):** any spend above zero, legal/tax/entity filings, KYB and payout rails, secrets/keys/authentication gates, and irreversible public commitments.
   - **Coordinator-Owned Shared Ops:** maintaining the lean root routing contract (under 1 KB), repository integration, cross-department tracking boards, and persisting `HANDOFF_WRITE_REQUEST` entries for read-only sub-agents.
4. **Architecture Diagram:** Include a concise Mermaid `flowchart LR` diagram explicitly showing `Human Gate -> Coordinator <-> CEO -> Specialist Departments -> Independent Evaluator`, including cross-department handoffs and independent pre-release review gates.

