---
name: harness-loop-graph-architect
description: Audits repositories against Levels 0-7 of Anthropic Harness Engineering, Loop Engineering, and Graph Engineering. Helps migrate non-deterministic prose rules out of project instruction files into deterministic deny walls and automated verification checks, design bounded verification loops with oscillation circuit-breakers, and structure multi-agent DAG execution graphs with fresh-context evaluators and failure attribution.
---
# Repo Harness, Loop & Graph Engineering Architect

Apply the **Harness -> Loop -> Graph -> Learning** maturity model so autonomous coding sessions rely on deterministic engineering boundaries rather than model memory.

## 1. Maturity Levels (0 to 7)
- **Level 0 — Chat:** Ad-hoc prompting with no repo guardrails or verification.
- **Level 1 — Harness (Hands):** Verified build, typecheck, lint, and test commands are documented and runnable.
- **Level 2 — Harness (Memory & Walls):** Non-negotiable rules (blocking secret files, protecting migrations, preventing destructive git commands) live in deterministic tool-permission deny rules, not solely in prose instruction files. Long-running work uses structured handoff artifacts (`features.json`, `progress.md`, and a deterministic baseline boot check).
- **Level 3 — Loop (Verifiable Check):** A deterministic verification check runs before the agent finishes and feeds concrete compiler/test diagnostics back into the loop whenever checks fail.
- **Level 4 — Loop (Convergence & Budget Cap):** Every verification loop has a hard iteration limit (for example, 8 attempts), a repeated-error circuit-breaker (halt after 3 identical normalized failure signatures), and an oscillation detector (halt on alternating A-B-A-B failures) plus an explicit spend cap.
- **Level 5 — Graph (Explicit DAG):** Independent parallel branches are modeled in a declarative DAG (`.harness/graph.json`) with typed nodes (`task`, `loop`, `evaluator`, `gate`), acyclic dependency edges, and shared state files.
- **Level 6 — Graph (Evaluator & Return Gates):** Mutating graphs separate code generation from an independent fresh-context evaluator node (Generator-Evaluator separation), bound every failure return edge with a positive integer retry limit, and require an explicit human release gate before production deploys.
- **Level 7 — Learning System (Failure Attribution):** Every failed run is logged to `.harness/failure-log.jsonl` under the exact layer that owned the failure (`prompt`, `context`, `harness`, `loop`, or `graph`), and that owning layer is hardened so the failure does not recur.

## 2. Non-Deterministic Rule Trap Audit
Prose instruction files are guidelines, not hard security walls. When auditing a repository, flag any prose rule that attempts to enforce:
1. Secret or environment file isolation (move to deterministic read/edit deny rules).
2. Protected directories such as database migrations (move to deterministic deny rules).
3. Destructive shell or git operations (move to deterministic command deny rules).
4. Mandatory test, typecheck, or lint passing before completion (move to a deterministic verification stop check).
5. Post-edit formatting (move to a deterministic post-edit check or CI formatter).

## 3. Graph Design Heuristic
- Keep tasks inside a **single bounded loop** whenever the work fits comfortably in one context window and one domain.
- Promote to a **DAG execution graph** when independent workstreams can run concurrently or when a fresh-context evaluator must review the diff independently of the generator's conversation history.
- Always verify topological acyclicity before execution and present parallel execution waves alongside a Mermaid `flowchart LR` diagram.

## 4. Multi-Department Sub-Harnesses & Outcome Memory Loops
When a single monorepo supports an entire company or multi-team operation, split responsibilities into isolated **department sub-harnesses** (for example: `engineering`, `marketing`, `finance`, and `compliance`):
- **Least-Privilege Isolation:** Non-engineering sub-harnesses remain read-only on production source trees and database migrations; every sub-harness blocks environment/secret files and destructive operations behind deterministic deny rules.
- **Modular Context Ceiling:** Keep each department's scoped context router under **2 KB** so sessions inherit global invariants without duplicating prose or bloating prompt tokens.
- **Continuous Memory Write-Back:** After every completed, failed, or blocked task, record `{ task, outcome, metricDelta, lesson, nextRule }` into an append-only department memory log (`.harness/subharnesses/<dept>/memory.jsonl`). Future runs read recent lessons first so institutional judgment compounds over time.
- **Polyglot Verification Hygiene:** In multi-language monorepos, maintain one unified root verification command covering every active product folder so newly added packages never silently escape verification gates.

