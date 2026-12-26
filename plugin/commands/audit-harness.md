---
description: Audit the current repository against Levels 0-7 of Harness, Loop & Graph Engineering and detect non-deterministic rule traps.
---
Audit the current repository using the `harness-loop-graph-architect` methodology:

1. Detect the repository's languages and available test, typecheck, and lint commands from its project manifests.
2. Inspect project instruction files (if present) for **non-deterministic rule traps** — hard rules about secrets, migrations, destructive git operations, formatting, or mandatory test execution that are written only as prose guidelines instead of deterministic permission boundaries or automated verification checks. Also note any root instruction file larger than 4 KiB.
3. Check all 7 maturity layers:
   - **L1:** Runnable test/typecheck/lint commands.
   - **L2:** Deterministic permission deny walls and long-running handoff files (`.harness/features.json`, `.harness/progress.md`).
   - **L3:** Deterministic verification stop check.
   - **L4:** Loop iteration cap and repeated-error / oscillation circuit-breaker.
   - **L5:** Declarative `.harness/graph.json` DAG.
   - **L6:** Fresh-context Evaluator node, bounded `onFail` retry limits, and human approval gate.
   - **L7:** Structured `.harness/failure-log.jsonl` attribution ledger.
4. Output a crisp **0–100 Maturity Score**, current **Level (L0–L7)**, a table of passing/missing checks, exact line numbers for any prose rule traps, and the highest-impact next step.
