# HarnessKit

**Stop babysitting your AI coding agent. Build a custom harness for your repo in 2 files, not a weekend detour.**

Most developers run AI coding agents the slow, painful way: watching every turn, clicking "Allow" on repeat, burning tokens in stuck retry loops, and cleaning up half-checked work because they don't have a harness built for their repo yet. HarnessKit helps you (or your coding agent reading this README) inspect your codebase as-is and assemble only the guardrails, test loops, and review gates your stack actually needs.

**Runtime guarantees:** `0` npm dependencies (Node.js 22+ ESM) · `0` network calls · `0` telemetry · read-only by default (`audit`, `graph`, `mcp`, `--dry-run`) · JSONC-safe config merge with backup · Windows/macOS/Linux portable.

## The Problem

<details>
<summary><strong>You spend half your session babysitting and clicking "Allow."</strong></summary>

Without hard boundaries, you either hover over every tool call or look away for two minutes and find an agent reading `.env` or running `git push --force` after context compaction wiped your prompt rules.

</details>

<details>
<summary><strong>Stuck loops quietly burn your tokens and personal time.</strong></summary>

Agents happily retry the same failing test ten times (or oscillate `A → B → A → B` while timestamps make every failure look brand-new), and if a naive stop hook gives up with `exit 0`, CI thinks broken code passed.

</details>

<details>
<summary><strong>Parallel agents ship half-checked work.</strong></summary>

Once you split tasks across multiple agents, circular dependencies sneak in and code gets marked "done" without an independent reviewer ever checking it.

</details>

<details>
<summary><strong>Rolling your own harness feels like a weekend detour, and frameworks hijack your repo.</strong></summary>

Every codebase has its own test runner and quirks. Nobody wants 30 boilerplate files, cloud phone-home scripts, or a tool that wipes their hand-commented `.claude/settings.json`.

</details>

## Why a Harness Pays for Itself

<details>
<summary><strong>Get your hours back and walk away with confidence.</strong></summary>

Deterministic boundaries and automatic test verification replace constant babysitting, so you can kick off real engineering work and come back to verified changes instead of clicking "Allow" all afternoon.

</details>

<details>
<summary><strong>Cut wasted token spend immediately.</strong></summary>

Circuit-broken loops catch repeating errors and `A → B → A → B` oscillations fast instead of quietly burning API credits on dead-end retries.

</details>

<details>
<summary><strong>Ship cleaner PRs with fewer rollbacks.</strong></summary>

Agents verify against *your* real test suite before finishing. When you scale to parallel agents, dependency graphs and independent review gates catch gaps before they ever reach your PR queue.

</details>

<details>
<summary><strong>Zero-lock-in ROI in two minutes.</strong></summary>

Start with 2 plain, reversible files tailored to your existing repo: no framework rewrite, no runtime dependencies, and no complexity tax for features you don't need yet.

</details>

## How HarnessKit Makes It Work

<details>
<summary><strong>Turns wishful instructions into real deny walls.</strong></summary>

Merges `.env*` secret blocks and destructive-command rules directly into `.claude/settings.json` with a comment-preserving JSONC merger and automatic `.claude/settings.json.bak` backup, keeping every comment and existing rule intact while explicitly allowing `git push --force-with-lease`.

</details>

<details>
<summary><strong>Wraps your test command in a circuit breaker that doesn't lie to CI.</strong></summary>

Scaffolds `.harness/verify-loop.mjs` for your stack (`npm test`, `pytest`, `cargo test`, or any `HARNESS_VERIFY_CMD` / `.harness/verify.cmd`), invoked via `$CLAUDE_PROJECT_DIR` so nested subdirectories never bypass the Stop hook. Strips volatile output (ANSI codes, timestamps, durations, hex addresses, `/tmp` paths) before hashing the last 64 KB of failure output, uses a 32 MB output buffer with distinct `TIMEOUT` / `OUTPUT_OVERFLOW` / `MISSING_EXECUTABLE` / `NONZERO_EXIT` reporting, isolates state per task/worktree, and always exits non-zero in CI.

</details>

<details>
<summary><strong>Enforces dependency order and independent review gates.</strong></summary>

`graph` catches cycles, duplicate IDs, and missing dependencies, prints parallel execution waves + Mermaid diagrams, and (`--strict-gates`) exits `1` if any producing branch skips a distinct downstream `evaluator` followed by a distinct `gate` / `human_gate`, or leaves an `onFail` edge without a finite `maxRetries` cap.

</details>

<details>
<summary><strong>Diagnoses your repo honestly before changing a byte, then proves guards live.</strong></summary>

`audit` separates *configured* guardrails from *verified* runtime evidence (requiring non-noop tests and real runtime checks/delivered outcomes before unlocking Levels 5-7) and catches unguarded rules hiding in `CLAUDE.md`, `**/CONTEXT.md`, or `.agents/rules/*.md`. Run `prove` to actively test deny rules, `$CLAUDE_PROJECT_DIR` subfolder resolution, and fail-closed verification without mutating source files:

```text
Stack: javascript (npm test) | Configured: 1 | Verified: 1 | Unverified: 0 | Rule traps: 2 | Warnings: 0
```

</details>

## Try It in 10 Seconds (Zero Files Touched)

Run a read-only scan yourself, or paste this repo URL to your coding agent and ask it to audit your repo and preview a 2-file harness with you:

```bash
git clone https://github.com/jsearsy/harnesskit.git /tmp/harnesskit
node /tmp/harnesskit/bin/harnesskit.mjs audit . --summary
node /tmp/harnesskit/bin/harnesskit.mjs audit . --json
node /tmp/harnesskit/bin/harnesskit.mjs init . --minimal --dry-run --json
```

**Claude Code plugin fast-track:**

```text
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```

## Build at Your Own Pace (Pick Only What Fits)

Start with 2 files and stop there, or layer up only when your workflow calls for it.

| Goal | Command | Files touched | Reversible |
| --- | --- | ---: | --- |
| See what's unguarded (Configured vs. Verified) | `node bin/harnesskit.mjs audit <dir> --json` | `0` | N/A |
| Actively prove installed guards live | `node bin/harnesskit.mjs prove <dir> --json` | `0` | N/A |
| Bare minimum: deny walls + strict test loop | `node bin/harnesskit.mjs init <dir> --minimal` | `2` | Delete 2 files (`.bak` kept) |
| Starter harness (+ progress handoff + `.gitignore`) | `node bin/harnesskit.mjs quickstart <dir>` | `5` | Preview first via `--dry-run` |
| Validate a multi-agent DAG + waves + Mermaid | `node bin/harnesskit.mjs graph <file> --strict-gates --json` | `0` | N/A |
| Team harness (+ DAG + read-only reviewer agent) | `node bin/harnesskit.mjs upgrade <dir> --tier team` | `+5` | Never overwrites customized files |
| Local stdio MCP tools (read-only by default) | `node bin/harnesskit.mjs mcp` | `0` | Writes off unless `--allow-writes` |

## Core Building Blocks

### 1. Audit, Prove & Minimal Scaffold (`audit`, `prove`, `init --minimal`)

```bash
# Human summary or strict JSON report (--strict-gates exits 1 on DAG gate violations)
node bin/harnesskit.mjs audit /path/to/repo --summary
node bin/harnesskit.mjs audit /path/to/repo --strict-gates --json

# Actively test deny rules, $CLAUDE_PROJECT_DIR subfolder resolution & fail-closed verifier
node bin/harnesskit.mjs prove /path/to/repo

# Install only .claude/settings.json deny walls + .harness/verify-loop.mjs
node bin/harnesskit.mjs init /path/to/repo --minimal
```

### 2. Circuit-Broken Verification Loop (`.harness/verify-loop.mjs`)

- **Strict CI / pre-push (`--strict`, default):** Always exits non-zero on failure, unconfigured test command, `TIMEOUT`, `OUTPUT_OVERFLOW`, `MISSING_EXECUTABLE`, or tripped breaker, making it safe for CI and git hooks.
- **Claude Stop-hook adapter (`--claude-stop-adapter`):** Invoked via `node "${CLAUDE_PROJECT_DIR:-.}/.harness/verify-loop.mjs" --claude-stop-adapter`, parses `stop_hook_active` from stdin, isolates per-task state (`.harness/loop-state.<taskId>.json`), persists `FAILED_BREAKER_TRIPPED` / `releasedTreeHash`, prints `{ continue: true, systemMessage }` JSON on stdout, and stays released until repo files (or `HARNESS_VERIFY_CMD`) change or `--reset-breaker` is run.
- **Custom command & timeout override:** Set `HARNESS_VERIFY_CMD` / `.harness/verify.cmd` and `HARNESS_VERIFY_TIMEOUT_MS` (default `300000` ms, `32 MB` output buffer). If no real test runner is detected, it fails closed instead of silently passing.

```bash
# Strict CI / pre-push (default)
node .harness/verify-loop.mjs --strict

# Override with your repo's exact check
HARNESS_VERIFY_CMD="cargo test --workspace" node .harness/verify-loop.mjs --strict

# Claude Code Stop-hook mode with per-task state isolation
node .harness/verify-loop.mjs --claude-stop-adapter --task-id task-42

# Re-arm after fixing the root cause
node .harness/verify-loop.mjs --reset-breaker
```

### 3. Multi-Agent Task Graph (`graph`)

Catches missing deps, duplicate IDs, and cycles, prints parallel execution waves + Mermaid diagrams, and (`--strict-gates`) exits `1` if any deliverable can finish without an `evaluator` and `gate`:

```bash
node bin/harnesskit.mjs graph /path/to/repo/.harness/graph.json --strict-gates --json
```

### 4. Read-Only MCP Server & Safe Snapshots (`mcp`, `snapshot`)

`harnesskit mcp` starts **read-only by default** (exposing only `harness_audit_repo`, `harness_validate_graph`, `harness_validate_subharnesses`, and in-memory `harness_export_snapshot`). `snapshot` exports allowlisted counts and task IDs while stripping raw lesson/failure prose by default:

```bash
# Attach read-only MCP server to any coding agent (opt into writes via --allow-writes)
node bin/harnesskit.mjs mcp

# Export allowlist-only snapshot JSON (opt into raw prose via --include-lessons)
node bin/harnesskit.mjs snapshot /path/to/repo --stdout --json
```

## Exit Code Contract

| Command | `0` | `1` | `2` |
| --- | --- | --- | --- |
| `verify-loop.mjs --strict` | Tests passed (or `--reset-breaker`) | Breaker tripped (`FAILED_BREAKER_TRIPPED`, `TIMEOUT`, `OUTPUT_OVERFLOW`) | Verification failed (`NONZERO_EXIT`, `MISSING_EXECUTABLE`) or unconfigured |
| `verify-loop.mjs --claude-stop-adapter` | Passed, or paused with `{ continue: true, systemMessage }` on stdout while tree unchanged | Fatal/config error | Retry requested, unconfigured command, or re-armed failure after file edit |
| `prove [dir]` | All active guard proofs passed | Any deny rule, subfolder hook, or fail-closed proof failed | N/A |
| `graph <file> --strict-gates` | Acyclic + strict Work -> Evaluator -> Gate ordering across all inputs | Cycle, duplicate ID, missing dep, role/order violation, or unbounded `onFail` | N/A |
| `audit [dir] [--strict-gates]` | Valid execution (or strict gates passed) | Invalid args, parse error, or `--strict-gates` violation | N/A |

## What HarnessKit Does NOT Do

- **Does not force a one-size-fits-all framework.** Keep your stack, directory layout, and `.claude/settings.json` comments. Adopt 2 files or stop after `audit`.
- **Does not spawn agents or replace your orchestrator.** `graph` validates dependencies and prints parallel waves; your coordinator runs them.
- **Does not execute project code during `audit`.** Audits inspect configuration, graph topology, and recorded evidence separately.
- **Does not phone home or collect secrets.** Local `.harness/operator.local.json` and loop-state files are auto-gitignored and excluded from snapshots.

---

## License

MIT © 2026-2027 Hypnotic Assembly LLC. Companion tools: [HarnessKit Visual HUD](https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/) · [TokenGuard IDE](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide) · [LicenseDrift CI](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard)
