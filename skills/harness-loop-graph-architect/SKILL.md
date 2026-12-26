---
name: harness-loop-graph-architect
description: Audits repositories against Levels 0-7 of Anthropic Harness Engineering, Loop Engineering, and Graph Engineering, migrates non-deterministic CLAUDE.md rules into deterministic hooks/deny walls, scaffolds exit-code-2 Stop-hook verification loops with oscillation circuit-breakers, and designs multi-agent DAG execution graphs. Use when setting up Claude Code harnesses, verification loops, Stop hooks, long-running agent handoff files, or multi-agent task graphs in a repository.
---
# Harness, Loop & Graph Engineering Architect

Follow the **Harness → Loop → Graph → Learning** progression so the agent relies on deterministic engineering boundaries instead of model memory:

1. **Audit First (`harness_audit_repo`):**
   - Run `harness_audit_repo` (or `npx harnesskit audit .`) to measure the repo's Maturity Level (L0–L7) and detect **non-deterministic rule traps** in `CLAUDE.md` / `AGENTS.md` (such as *"never read .env"*, *"don't touch migrations"*, *"always run tests"*).
   - Never leave non-negotiable rules solely in prose instructions — models treat prose as guidelines, not walls.

2. **Scaffold Deterministic Walls & Session Handoff (`harness_scaffold_repo`):**
   - Enforce `.env*`, private keys, `migrations/`, and destructive shell commands in `.claude/settings.json` `permissions.deny`.
   - Maintain `.harness/features.json`, `.harness/progress.md`, and `.harness/init.sh` so multi-window sessions start cleanly from verified git state.

3. **Bound Verification Loops with Convergence Circuit-Breakers (`harness_check_convergence`):**
   - Wire test, typecheck, and lint checks into an **exit-code-2 `Stop` hook** (`.harness/verify-loop.mjs`) so the harness sends failing checks back into the loop automatically.
   - Always pair loops with an **oscillation & max-iteration circuit-breaker** (`maxSameError=3`, `maxIterations=8`) and a hard dollar-spend cap (such as TokenGuard IDE) so overnight loops never burn unbounded API credits.

4. **Promote to a DAG Execution Graph Only When Branches Are Independent (`harness_validate_graph`):**
   - If work fits cleanly in one agent context, keep it in a single converging loop.
   - When independent workstreams (e.g., backend + tests, or Generator + fresh-context Evaluator) should run cleanly with explicit return paths, declare `.harness/graph.json` with typed `task` / `loop` / `evaluator` / `gate` nodes, bounded `onFail` `maxRetries`, and validate acyclicity + parallel waves with `harness_validate_graph`.

5. **Learn at the Layer That Owned the Failure (`harness_log_failure`):**
   - After any failed agent run, log the failure to `.harness/failure-log.jsonl` under the exact owning layer (`prompt` | `context` | `harness` | `loop` | `graph`) and fix that layer so the next run is cheaper and more reliable.
