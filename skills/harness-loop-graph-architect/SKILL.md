---
name: harness-loop-graph-architect
description: Audits repositories against HarnessKit Levels 0-7 (Harness, Loop & Graph Engineering), migrates non-deterministic CLAUDE.md rules into deterministic hooks/deny walls, scaffolds exit-code-2 Stop-hook verification loops with oscillation circuit-breakers, and validates multi-agent DAG execution graphs. Use when setting up Claude Code harnesses, verification loops, Stop hooks, long-running agent handoff files, or multi-agent task graphs in a repository.
---
# Harness, Loop & Graph Engineering Architect

Follow the **Harness -> Loop -> Graph -> Learning** progression so the agent relies on deterministic engineering boundaries instead of model memory.

> **Read-Only Default MCP Mode:** `harnesskit mcp` exposes only four read-only tools by default: `harness_audit_repo`, `harness_validate_graph`, `harness_validate_subharnesses`, and in-memory `harness_export_snapshot`. Use the local CLI (`node bin/harnesskit.mjs ...`) or explicitly launch `node bin/harnesskit.mjs mcp --allow-writes` for mutating operations.

1. **Audit First (Read-Only MCP: `harness_audit_repo`):**
   - Call `harness_audit_repo` (or run `node bin/harnesskit.mjs audit . --summary`) to measure the repo against HarnessKit Levels 0-7 (Harness, Loop & Graph Engineering), separate *Configured* static files from *Verified* runtime evidence, and detect **non-deterministic rule traps** in `CLAUDE.md` / `AGENTS.md` / `**/CONTEXT.md` / `.agents/rules/*.md`.
   - Never leave non-negotiable rules solely in prose instructions. Models treat prose as guidelines, not walls.

2. **Scaffold Deterministic Walls & Session Handoff (CLI or `--allow-writes`):**
   - Run `node bin/harnesskit.mjs init . --minimal` (or `node bin/harnesskit.mjs quickstart .`, or `harness_quickstart_repo` when `--allow-writes` is enabled) to merge `.env*`, private keys, and destructive shell/git deny rules into `.claude/settings.json` (comment-preserving JSONC merge with automatic `.claude/settings.json.bak` backup, explicitly allowing `git push --force-with-lease`).
   - Maintain `.harness/features.json`, `.harness/progress.md`, and `.harness/init.sh` (via `node bin/harnesskit.mjs upgrade . --tier team`) so multi-window sessions start cleanly from verified git state.

3. **Bound Verification Loops & Prove Active Guards (CLI):**
   - Wire test, typecheck, and lint checks into `.harness/verify-loop.mjs`, invoked from `.claude/settings.json` Stop hooks via `node "${CLAUDE_PROJECT_DIR:-.}/.harness/verify-loop.mjs" --claude-stop-adapter` so nested working directories never bypass verification.
   - Use `--strict` (the default) in CI and pre-push hooks so failures, timeouts (`TIMEOUT`), and tripped circuit-breakers always exit non-zero.
   - Run `node bin/harnesskit.mjs prove .` to actively verify deny rules, `$CLAUDE_PROJECT_DIR` subfolder resolution, and fail-closed verification without mutating repository source files.

4. **Promote to a DAG Execution Graph Only When Branches Are Independent (Read-Only MCP: `harness_validate_graph`):**
   - If work fits cleanly in one agent context, keep it in a single converging loop.
   - When independent workstreams (for example, implementation + tests, or Generator + fresh-context Evaluator) should run in parallel with explicit return paths, declare `.harness/graph.json` with typed `task` / `loop` / `evaluator` / `gate` nodes, bounded `onFail` `maxRetries`, and validate acyclicity + gate reachability with `harness_validate_graph` (or `node bin/harnesskit.mjs graph .harness/graph.json --strict-gates`).

5. **Audit Sub-Harnesses, Export Snapshots & Learn by Layer (Read-Only MCP + CLI):**
   - Validate multi-department isolation and delivered-only outcomes via `harness_validate_subharnesses`, and export allowlist-only HUD state via `harness_export_snapshot` (in-memory in read-only mode).
   - After any failed agent run, log the failure to `.harness/failure-log.jsonl` via `node bin/harnesskit.mjs failures log . --layer <prompt|context|harness|loop|graph> --issue "<summary>"` (or `harness_log_failure` under `--allow-writes`) and promote recurring issues into deterministic rules.
