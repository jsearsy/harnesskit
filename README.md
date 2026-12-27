# HarnessKit

**Your coding agent can't say it's done until your tests pass, and it won't burn tokens looping.**

Most developers run AI coding agents the slow way: clicking "Allow" on repeat, watching agents stop with broken tests, or burning tokens in stuck retry loops. HarnessKit gives your repo deterministic deny walls, a session-scoped circuit-broken verification loop (zero-copy via the Claude Code plugin or 2 plain files via CLI), honest Enforced-vs-Missing audits, and strict DAG review gates.

**Runtime guarantees:** `0` npm dependencies (Node.js 22+ ESM) · `0` network calls · `0` telemetry · read-only by default (`audit`, `prove`, `graph`, `mcp`, `--dry-run`) · JSONC-safe config merge with `.bak` backup · Windows/macOS/Linux portable.

## The Problem

<details>
<summary><strong>You spend half your session babysitting and clicking "Allow."</strong></summary>

Without hard boundaries, you either hover over every tool call or look away for two minutes and find an agent reading `.env`, editing your verification hook to `true`, or running `git push --force` after context compaction wiped your prompt rules.

</details>

<details>
<summary><strong>Stuck loops quietly burn your tokens and personal time.</strong></summary>

Agents happily retry the same failing test ten times (or oscillate `A -> B -> A -> B` while timestamps make every failure look brand-new), and naive stop hooks either falsely stall while you fix errors one-by-one or leak failure counts across separate sessions.

</details>

<details>
<summary><strong>Parallel agents ship half-checked work.</strong></summary>

Once you split tasks across multiple agents, circular dependencies sneak in and code gets marked "done" without an independent reviewer ever checking it.

</details>

<details>
<summary><strong>Rolling your own harness feels like a weekend detour, and frameworks hijack your repo.</strong></summary>

Every codebase has its own test or typecheck command. Nobody wants 30 boilerplate files, cloud phone-home scripts, or a tool that wipes their hand-commented `.claude/settings.json`.

</details>

## Why a Harness Pays for Itself

<details>
<summary><strong>Get your hours back and walk away with confidence.</strong></summary>

Deterministic boundaries and automatic test verification replace constant babysitting, so you can kick off real engineering work and come back to verified changes instead of clicking "Allow" all afternoon.

</details>

<details>
<summary><strong>Cut wasted token spend immediately.</strong></summary>

Circuit-broken loops hash the full normalized 64 KB output tail (so fixing 10 TypeScript errors down to 6 never falsely stalls), isolate failure counts per Claude Code `session_id`, and catch true stalls or `A -> B -> A -> B` oscillations fast.

</details>

<details>
<summary><strong>Ship cleaner PRs with fewer rollbacks.</strong></summary>

Agents verify against *your* real test or typecheck suite before finishing, and cannot silently disable `.harness/verify.cmd` with `true` or `exit 0`. When you scale to parallel agents, dependency graphs and independent review gates catch gaps before they reach your PR queue.

</details>

<details>
<summary><strong>Zero-lock-in ROI in two minutes.</strong></summary>

Install the Claude Code plugin for zero-copy Stop-hook enforcement (`hooks/hooks.json` -> `verify-hook`), or scaffold 2 plain reversible files via CLI with zero runtime dependencies and zero framework lock-in.

</details>

## How HarnessKit Makes It Work

<details>
<summary><strong>Turns wishful instructions into real deny walls (including self-tamper blocks).</strong></summary>

Merges `.env*` secret blocks, self-tamper blocks (`Edit(.harness/verify.cmd)`, `Edit(.harness/verify-loop.mjs)`, `Edit(.claude/settings.json)`), and expanded destructive rules (`git -C * push --force*`, `git push * +*`, `rm -r -f *`, `git clean -xdf*`) directly into `.claude/settings.json` with a comment-preserving JSONC merger and `.claude/settings.json.bak` backup, while explicitly allowing `git push --force-with-lease`.

</details>

<details>
<summary><strong>Wraps your test command in a session-scoped circuit breaker that doesn't lie to CI.</strong></summary>

Runs either zero-copy via plugin `hooks/hooks.json` (`harnesskit verify-hook --claude-stop-adapter`) or standalone via `.harness/verify-loop.mjs` (`$CLAUDE_PROJECT_DIR` safe from nested subfolders). Rejects no-op `.harness/verify.cmd` stubs (`VERIFY_CMD_IS_NOOP`), hashes the full normalized 64 KB output tail (no 600-char prefix truncation), isolates state per `session_id` and `taskId`, uses a 32 MB output buffer with distinct `TIMEOUT` / `OUTPUT_OVERFLOW` / `MISSING_EXECUTABLE` / `NONZERO_EXIT` reporting, and always exits non-zero in `--strict` CI mode.

</details>

<details>
<summary><strong>Enforces dependency order and independent review gates.</strong></summary>

`graph` catches cycles, duplicate IDs, and missing dependencies, prints parallel execution waves + Mermaid diagrams, and (`--strict-gates`) exits `1` if any producing branch skips a distinct downstream `evaluator` followed by a distinct `gate` / `human_gate`, or leaves an `onFail` edge without a finite `maxRetries` cap.

</details>

<details>
<summary><strong>Reports Enforced vs. Missing honestly, then proves local config matchers and strict blocking.</strong></summary>

`audit` reports **Enforced vs. Configured Only vs. Missing** capabilities (without vanity `0-100` headline inflation), respects `@AGENTS.md` import directives without false hollow-file penalties, flags no-op `.harness/verify.cmd` stubs, and catches unguarded rules hiding in `CLAUDE.md`, `**/CONTEXT.md`, or `.agents/rules/*.md`. Run `prove` for a local **Config Rule-Matcher Proof** against `.claude/settings.json` (verifying configured patterns locally rather than a live Claude Code host session), `$CLAUDE_PROJECT_DIR` subfolder hook resolution, and fail-closed verification:

```text
HarnessKit Audit Summary - typescript (npm test)
Enforced: 3 | Configured Only: 1 | Missing: 1 | Rule traps: 0 | Warnings: 0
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

**Claude Code plugin fast-track (Zero-Copy Stop Hook via `hooks/hooks.json`):**

```text
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```

Installing the plugin automatically wires `hooks/hooks.json` to run `node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" verify-hook --claude-stop-adapter` on every Stop turn with zero files copied into your repo. Unconfigured folders without a `.harness/verify.cmd` or detected test/typecheck script emit a clean notice without bricking docs-only directories, while any repo with tests or `.harness/verify.cmd` is enforced immediately.

## Build at Your Own Pace (Pick Only What Fits)

Start zero-copy with the plugin, scaffold 2 files via CLI, or layer up only when your workflow calls for it.

| Goal | Command | Files touched | Reversible |
| --- | --- | ---: | --- |
| See what's Enforced vs. Missing | `node bin/harnesskit.mjs audit <dir> --summary` | `0` | N/A |
| Run Config Rule-Matcher & strict loop proof | `node bin/harnesskit.mjs prove <dir> --json` | `0` | N/A |
| Zero-copy verification hook (built-in) | `node bin/harnesskit.mjs verify-hook <dir> --strict` | `0` | N/A |
| Bare minimum: deny walls + strict test loop | `node bin/harnesskit.mjs init <dir> --minimal` | `2` | Delete 2 files (`.bak` kept) |
| Starter harness (+ progress ledger + `.gitignore`) | `node bin/harnesskit.mjs quickstart <dir>` | `5` | Preview first via `--dry-run` |
| Validate a multi-agent DAG + waves + Mermaid | `node bin/harnesskit.mjs graph <file> --strict-gates --json` | `0` | N/A |
| Team harness (+ DAG + `init.sh` + read-only reviewer) | `node bin/harnesskit.mjs upgrade <dir> --tier team` | `+5` | Never overwrites customized files |
| Local stdio MCP tools (3 read-only tools by default) | `node bin/harnesskit.mjs mcp` | `0` | Writes off unless `--allow-writes` |

## Core Building Blocks

### 1. Audit, Prove & Minimal Scaffold (`audit`, `prove`, `init --minimal`)

```bash
# Honest Enforced-vs-Missing summary or strict JSON report
node bin/harnesskit.mjs audit /path/to/repo --summary
node bin/harnesskit.mjs audit /path/to/repo --strict-gates --json

# Config Rule-Matcher Proof (.claude/settings.json local patterns), subfolder hook & fail-closed verifier
node bin/harnesskit.mjs prove /path/to/repo

# Install only .claude/settings.json deny walls + .harness/verify-loop.mjs
node bin/harnesskit.mjs init /path/to/repo --minimal
```

### 2. Zero-Copy Verifier (`verify-hook`) & Standalone Loop (`.harness/verify-loop.mjs`)

- **Strict CI / pre-push (`--strict`, default):** Always exits non-zero on failure, unconfigured test command, no-op `.harness/verify.cmd` (`VERIFY_CMD_IS_NOOP`), `TIMEOUT`, `OUTPUT_OVERFLOW`, `MISSING_EXECUTABLE`, or tripped breaker.
- **Claude Stop-hook adapter (`--claude-stop-adapter`):** Reads `stop_hook_active` and `session_id` from Stop-hook stdin JSON, isolates per-session and per-task state (`.harness/loop-state.<taskId>.s-<hash>.json`), hashes the full normalized 64 KB output tail (never falsely stalling during progressive error fixes), prints `{ continue: true, systemMessage }` JSON on stdout when tripped, and stays released until repo files (or `HARNESS_VERIFY_CMD`) change or `--reset-breaker` is run.
- **Custom command & timeout override:** Set `HARNESS_VERIFY_CMD` or `.harness/verify.cmd` (rejects `true`, `:`, `exit 0`, or no-op stubs) and `HARNESS_VERIFY_TIMEOUT_MS` (default `300000` ms, `32 MB` output buffer).

```bash
# Built-in zero-copy strict verifier
node bin/harnesskit.mjs verify-hook /path/to/repo --strict

# Standalone strict verifier (after init --minimal)
node .harness/verify-loop.mjs --strict

# Override with your repo's exact check
HARNESS_VERIFY_CMD="cargo test --workspace" node .harness/verify-loop.mjs --strict

# Re-arm after fixing the root cause
node .harness/verify-loop.mjs --reset-breaker
```

### 3. Multi-Agent Task Graph (`graph`)

Catches missing deps, duplicate IDs, and cycles, prints parallel execution waves + Mermaid diagrams, and (`--strict-gates`) exits `1` if any deliverable can finish without an independent `evaluator` followed by a `gate`:

```bash
node bin/harnesskit.mjs graph /path/to/repo/.harness/graph.json --strict-gates --json
```

### 4. Read-Only Default MCP Server (`mcp`)

`harnesskit mcp` starts **read-only by default** with 3 focused tools: `harness_audit_repo`, `harness_validate_graph`, and `harness_prove_guards`. Pass `--allow-writes` to explicitly opt into `harness_quickstart_repo`, `harness_upgrade_tier`, `harness_scaffold_repo`, and `harness_check_convergence`:

```bash
# Read-only MCP server (3 tools)
node bin/harnesskit.mjs mcp

# Opt-in write mode (7 tools)
node bin/harnesskit.mjs mcp --allow-writes
```

## Exit Code Contract

| Command | `0` | `1` | `2` |
| --- | --- | --- | --- |
| `verify-hook --strict` / `verify-loop.mjs --strict` | Tests passed (or `--reset-breaker`) | Breaker tripped (`FAILED_BREAKER_TRIPPED`, `TIMEOUT`, `OUTPUT_OVERFLOW`) | Verification failed (`NONZERO_EXIT`, `MISSING_EXECUTABLE`), `VERIFY_CMD_IS_NOOP`, or unconfigured |
| `verify-hook --claude-stop-adapter` / `verify-loop.mjs --claude-stop-adapter` | Passed, paused with `{ continue: true, systemMessage }` while tree unchanged, or unconfigured directory skip (`verify-hook`) | Fatal/config error | Retry requested, `VERIFY_CMD_IS_NOOP`, or re-armed failure after file edit |
| `prove [dir]` | All guard proofs passed (Config Rule-Matcher Proof, subfolder hook, strict blocking & non-noop `verify.cmd`) | Any proof failed or `VERIFY_CMD_IS_NOOP` detected | N/A |
| `graph <file> --strict-gates` | Acyclic + strict Work -> Evaluator -> Gate ordering across all inputs | Cycle, duplicate ID, missing dep, role/order violation, or unbounded `onFail` | N/A |
| `audit [dir] [--strict-gates]` | Valid execution (or strict gates passed) | Invalid args, parse error, or `--strict-gates` violation | N/A |

## What HarnessKit Does NOT Do

- **Does not force a one-size-fits-all framework.** Keep your stack, directory layout, and `.claude/settings.json` comments. Run zero-copy via the plugin, adopt 2 files, or stop after `audit`.
- **Does not spawn agents or replace your orchestrator.** `graph` validates dependencies and prints parallel waves; your coordinator runs them.
- **Does not claim `prove` tests a live Claude Code host session.** `prove` runs a deterministic local **Config Rule-Matcher Proof** against your `.claude/settings.json` patterns plus live execution of your Stop hook and strict verifier.
- **Does not phone home or collect secrets.** Local `.harness/operator.local.json` and loop-state files are auto-gitignored.

---

## License

MIT © 2026-2027 Hypnotic Assembly LLC. Companion tools: [TokenGuard IDE](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide) · [LicenseDrift CI](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard)
