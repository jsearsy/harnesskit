---
name: harness-loop-graph-architect
description: Audits repositories against Levels 0-7 of Anthropic Harness Engineering, Loop Engineering, and Graph Engineering. Helps teams start with a 60-second Level 4 starter blueprint, migrate non-deterministic prose rules into deterministic deny walls and automated verification checks, progress to Level 6 Builder/Reviewer DAG graphs, and design Level 7 multi-department sub-harnesses with enforced delegation and failure attribution.
---
# Repo Harness, Loop & Graph Engineering Architect

Apply the **Harness -> Loop -> Graph -> Learning** maturity model progressively so autonomous coding sessions rely on deterministic engineering boundaries rather than model memory.

## 1. Progressive Adoption Ladder (Day 1 -> Day 7 -> Day 30)
- **Day 1 — Starter (Level 4):** Start small with zero jargon: deterministic deny boundaries for secret/environment files and destructive operations, a bounded verification loop (max 8 attempts, 3 same-error circuit-breaker, oscillation detection), a clean `.harness/progress.md` session ledger, and a gitignored local operator preferences JSON convention inside `.harness/` separating personal interaction preferences from shared repository defaults.
- **Day 7 — Team Graph (Level 6):** Add structured multi-window handoff artifacts (`.harness/features.json` and baseline boot checks), a declarative `.harness/graph.json` DAG, and paired Builder plus independent read-only Reviewer roles for fresh-context verification.
- **Day 30 — Org & C-Suite Sub-Harnesses (Level 7):** Add `.harness/failure-log.jsonl` failure-layer attribution, isolated department sub-harnesses (default 5-department mode or opt-in 6-department C-Suite preset adding `ceo` alongside `engineering`, `product`, `marketing`, `finance`, `compliance`), explicit Human Gate boundaries, matching scoped sub-agent role definitions, a compact coordinator routing contract (under 1 KB), `HANDOFF_WRITE_REQUEST` persistence for read-only agents, and verified delegation evidence in department memory logs.

## 2. Maturity Levels (0 to 7)
- **Level 0 — Chat:** Ad-hoc prompting with no repo guardrails or verification.
- **Level 1 — Harness (Hands):** Verified build, typecheck, lint, and test commands are documented and runnable.
- **Level 2 — Harness (Memory & Walls):** Non-negotiable rules (blocking secret files, protecting migrations, preventing destructive git commands) live in deterministic tool-permission deny rules, not solely in prose instruction files. Session handoff starts with `.harness/progress.md`, and personal operator configuration stays strictly gitignored so private style preferences never leak into shared repositories.
- **Level 3 — Loop (Verifiable Check):** A deterministic verification check runs before the agent finishes and feeds concrete compiler/test diagnostics back into the loop whenever checks fail.
- **Level 4 — Loop (Convergence & Budget Cap):** Every verification loop has a hard iteration limit (for example, 8 attempts), a repeated-error circuit-breaker (halt after 3 identical normalized failure signatures), and an oscillation detector (halt on alternating A-B-A-B failures) plus an explicit spend cap.
- **Level 5 — Graph (Explicit DAG):** Independent parallel branches are modeled in a declarative DAG (`.harness/graph.json`) with typed nodes (`task`, `loop`, `evaluator`, `gate`), acyclic dependency edges, and shared state files.
- **Level 6 — Graph (Evaluator & Return Gates):** Mutating graphs separate code generation from an independent fresh-context evaluator node (Generator-Evaluator separation), bound every failure return edge with a positive integer retry limit, and require an explicit human release gate before production deploys.
- **Level 7 — Learning System (Failure Attribution & Enforced Delegation):** Every failed run is logged to `.harness/failure-log.jsonl` under the exact layer that owned the failure (`prompt`, `context`, `harness`, `loop`, or `graph`), and every configured department sub-harness has both a matching scoped sub-agent role and recorded post-init execution evidence.

## 3. Non-Deterministic Rule Trap Audit
Prose instruction files are guidelines, not hard security walls. When auditing a repository, flag any prose rule that attempts to enforce:
1. Secret or environment file isolation (move to deterministic read/edit deny rules).
2. Protected directories such as database migrations (move to deterministic deny rules).
3. Destructive shell or git operations (move to deterministic command deny rules).
4. Mandatory test, typecheck, or lint passing before completion (move to a deterministic verification stop check).
5. Post-edit formatting (move to a deterministic post-edit check or CI formatter).

## 4. Graph Design Heuristic
- Keep tasks inside a **single bounded loop** whenever the work fits comfortably in one context window and one domain.
- Promote to a **DAG execution graph** when independent workstreams can run concurrently or when a fresh-context evaluator must review the diff independently of the generator's conversation history.
- Always verify topological acyclicity before execution and present parallel execution waves alongside a Mermaid `flowchart LR` diagram.

## 5. Multi-Department & C-Suite Sub-Harnesses, Human Gate & Runtime Delegation
When a single monorepo supports an entire company or multi-team operation, split responsibilities into isolated **department sub-harnesses** (default `engineering`, `product`, `marketing`, `finance`, `compliance`, or opt-in **C-Suite mode** adding `ceo`):
- **Least-Privilege Isolation:** Non-engineering sub-harnesses (including `ceo`, `product`, `finance`, and `compliance`) remain read-only on production source trees and database migrations; every sub-harness blocks environment/secret files and destructive operations behind deterministic deny rules.
- **Explicit Human Gate ("What Doesn't Fit"):** Separate non-delegable human authority from autonomous work in both configuration and routing contracts. No agent may execute spend above zero, legal/tax/entity filings, KYB or payout rail setup, secret/key/authentication gates, or irreversible public commitments. Keep shared cross-department coordination (root routing contract, git integration, and read-only memory persistence) owned by the Coordinator.
- **Proactive Board Proposals & Change Decision Records (CDRs):** In C-Suite mode, the `ceo` sub-harness audits cross-department bottlenecks and idle departments (departments with one or fewer executed tasks while siblings have three or more) and drafts 1-page Board Proposals under `docs/executive/proposals/` containing an executive verdict, cross-department sign-offs, zero-spend sprint scope versus Human Gate asks, 14-day and 30-day kill criteria, three decision options, and a Change Decision Record (CDR) entry for the Human Operator.
- **Read-Only Persistence Handoff (`HANDOFF_WRITE_REQUEST`):** Strict read-only or non-shell evaluators (`compliance`, `finance`, and executive/product advisors without shell access) must never be instructed to run shell logging commands. Instead, they return a structured `HANDOFF_WRITE_REQUEST` JSON object (`department`, `agentId`, `memoryEntry`) so the Coordinator validates and appends the outcome to that department's append-only JSONL memory log under `.harness/subharnesses/<dept>/`, eliminating the read-only persistence deadlock.
- **Modular Context Ceiling:** Keep each department's scoped context router strictly under **2 KB** and the coordinator routing contract strictly under **1 KB** (even across all 6 C-Suite departments) so sessions inherit global invariants without duplicating prose or bloating prompt tokens.
- **Enforced Runtime Delegation & Polyglot Verification Hygiene:** Pair every department specification with a dedicated scoped sub-agent definition, inspect each department's append-only JSONL memory log under `.harness/subharnesses/<dept>/` for real post-init task records so sub-harnesses do not remain paper-only configs, and maintain one unified root verification command covering every active product folder in polyglot monorepos.

