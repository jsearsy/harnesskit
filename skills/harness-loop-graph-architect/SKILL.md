---
name: harness-loop-graph-architect
description: Audits repositories against HarnessKit Levels 0-7 (Harness, Loop & Graph Engineering), migrates non-deterministic CLAUDE.md rules into deterministic hooks and deny walls, runs zero-copy Stop-hook verification loops with session-scoped oscillation circuit-breakers, and validates multi-agent DAG execution graphs. Use when setting up Claude Code harnesses, verification loops, Stop hooks, long-running agent handoff files, or multi-agent task graphs in a repository.
---
# Harness, Loop & Graph Engineering Architect

Follow the **Harness -> Loop -> Graph** progression so the agent relies on deterministic engineering boundaries instead of model memory.

> **Read-Only Default MCP Mode:** `harnesskit mcp` exposes only three read-only tools by default: `harness_audit_repo`, `harness_validate_graph`, and `harness_prove_guards`. Use the local CLI (`node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" ...`) or explicitly launch `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" mcp --allow-writes` for mutating operations.

1. **Audit First (Read-Only MCP: `harness_audit_repo`):**
   - Call `harness_audit_repo` (or run `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" audit . --summary`) to inspect **Enforced vs. Configured Only vs. Missing** guardrails against HarnessKit Levels 0-7 (Harness, Loop & Graph Engineering), detect **non-deterministic rule traps** in `CLAUDE.md` / `AGENTS.md` / `**/CONTEXT.md` / `.agents/rules/*.md`, and catch no-op `.harness/verify.cmd` stubs (`VERIFY_CMD_IS_NOOP`).
   - Never leave non-negotiable rules solely in prose instructions. Models treat prose as guidelines, not walls.

2. **Zero-Copy Plugin Stop Hook or Standalone Guardrails (`verify-hook`, `init --minimal`, `quickstart`):**
   - When installed as a Claude Code plugin, `hooks/hooks.json` automatically invokes `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" verify-hook --claude-stop-adapter` on every Stop turn with zero files copied into your repo.
   - To install standalone project guardrails that work even without the plugin, run `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" init . --minimal` (or `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" quickstart .`). This merges `.env*`, private keys, harness self-tamper rules (`Edit(.harness/verify.cmd)`, `Edit(.harness/verify-loop.mjs)`, `Edit(.claude/settings.json)`), and destructive shell/git deny rules into `.claude/settings.json` with a comment-preserving JSONC merger and `.claude/settings.json.bak` backup while explicitly allowing `git push --force-with-lease`.
   - When you need multi-session handoff files (`.harness/features.json`, `.harness/init.sh`, `.harness/graph.json`, and native `builder` / read-only `reviewer` agents), run `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" upgrade . --tier team`.

3. **Bound Verification Loops & Prove Local Guards (Read-Only MCP: `harness_prove_guards`):**
   - Verification hashes the full normalized 64 KB output tail (so progressive error fixes never falsely trip `"stalled"`), scopes failure counts to Claude Code's `session_id` so separate sessions never collide, and always exits non-zero in `--strict` CI mode.
   - Run `harness_prove_guards` (or `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" prove .`) to run a local **Config Rule-Matcher Proof** on `.claude/settings.json`, verify `$CLAUDE_PROJECT_DIR` subfolder resolution, confirm `.harness/verify.cmd` is not a no-op stub, and verify strict non-zero failure blocking without mutating repository source files.

4. **Promote to a DAG Execution Graph Only When Branches Are Independent (Read-Only MCP: `harness_validate_graph`):**
   - If work fits cleanly in one agent context, keep it in a single converging loop.
   - When independent workstreams (for example, implementation + tests, or builder + fresh-context evaluator) should run in parallel with explicit return paths, declare `.harness/graph.json` with typed `task` / `loop` / `evaluator` / `gate` nodes, bounded `onFail` `maxRetries`, and validate acyclicity + gate reachability with `harness_validate_graph` (or `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" graph .harness/graph.json --strict-gates`).
