# HarnessKit

Deterministic guardrails, strict test-verification loops, and task-DAG gate validation for AI coding agents.

**Runtime guarantees:** `0` npm dependencies (Node.js 22+ ESM) · `0` network calls · `0` telemetry · read-only by default (`audit`, `graph`, `mcp`, `--dry-run`) · JSONC-safe config merge with backup · Windows/macOS/Linux portable.

## Evaluate in 10 Seconds (Read-Only, Zero Files Touched)

```bash
git clone https://github.com/jsearsy/harnesskit.git /tmp/harnesskit
node /tmp/harnesskit/bin/harnesskit.mjs audit . --json
node /tmp/harnesskit/bin/harnesskit.mjs init . --minimal --dry-run --json
```

Both commands run offline, execute no repo code, and modify `0` bytes.

## The Problem

- **Coding agents ignore safety rules when you aren't watching.** Even when your instructions say "don't touch `.env`" or "run tests before pushing," an agent can still leak secrets, run destructive commands, or ship broken code.
- **Stuck agent loops burn time and tokens — or let failing code slip through.** Agents repeat the same failing fix in circles, while naive stop hooks exit `0` when giving up and make CI report green on broken builds.
- **Parallel agent work skips review.** Once multiple agents split a task, it is easy to hit circular dependencies or merge work that never passed an independent review gate.
- **Safety tooling is usually invasive and heavy.** Teams skip agent guardrails when installing them requires npm dependencies, phones home with repo data, or overwrites existing `.claude/settings.json` rules.

## What HarnessKit Does

- **Turns soft instructions into hard guardrails:** Merges `.env*` and destructive-command deny rules directly into `.claude/settings.json` using a JSONC-safe merger with automatic backups, preserving existing rules and comments.
- **Stops runaway retries without lying to CI:** Generates `.harness/verify-loop.mjs` with normalized output hashing (stripping durations, timestamps, and `/tmp` paths so identical failures reliably trip the breaker), strict non-zero CI exit codes by default, and a separate `--claude-stop-adapter` mode with per-task state isolation.
- **Enforces dependency order and review gates:** Validates `.harness/graph.json` for cycles, prints parallel execution waves + Mermaid diagrams, and (`--strict-gates`) exits `1` if any deliverable bypasses an independent evaluator and approval gate.
- **Stays offline, zero-dependency, and read-only by default:** Pure Node.js 22+ ESM with `0` network calls; `audit` separates *configured* guardrails from *verified* evidence, and `mcp` exposes only read-only tools unless `--allow-writes` is explicitly passed.

## Adopt Only What You Need

HarnessKit is modular — adopt a single primitive without buying into the rest.

| Need | Command | Files touched | Reversible |
| --- | --- | ---: | --- |
| Read-only repo audit (Configured vs. Verified) | `node bin/harnesskit.mjs audit <dir> --json` | `0` | N/A |
| Deny walls + strict test loop only | `node bin/harnesskit.mjs init <dir> --minimal` | `2` | Delete 2 files (backup kept) |
| Starter safety net (+ progress handoff + `.gitignore`) | `node bin/harnesskit.mjs quickstart <dir>` | `5` | Preview via `--dry-run` |
| Multi-agent DAG validation + wave order + Mermaid | `node bin/harnesskit.mjs graph <file> --strict-gates --json` | `0` | N/A |
| Team DAG + read-only reviewer agent | `node bin/harnesskit.mjs upgrade <dir> --tier team` | `+5` | Never overwrites customized files |
| Local stdio MCP tools (read-only by default) | `node bin/harnesskit.mjs mcp` | `0` | Write tools disabled unless `--allow-writes` |

## Usage

### 1. Audit a Repo (`audit`)

Separates **configured** guardrails from **verified** execution evidence, validates `.harness/graph.json` directly for cycles, and scans nested instruction files (`**/CONTEXT.md`, `.agents/rules/*.md`) for unguarded rules:

```bash
node bin/harnesskit.mjs audit /path/to/repo --summary
node bin/harnesskit.mjs audit /path/to/repo --strict-gates --json
```

### 2. Strict Verification Loop (`.harness/verify-loop.mjs`)

Strips ANSI codes, durations, timestamps, hex addresses, and `/tmp` paths before hashing failure output so repeating errors trip the circuit breaker reliably.

- **Default (`--strict`)**: Safe for CI and pre-push hooks — **always exits non-zero** on failure, timeout, missing test command, or tripped breaker.
- **Claude Stop-hook adapter (`--claude-stop-adapter`)**: Isolated per-task state (`.harness/loop-state.<taskId>.json`) with explicit `FAILED_BREAKER_TRIPPED` status; emits the bounded stop-release signal only in adapter mode.
- **Explicit command override**: Set `HARNESS_VERIFY_CMD` or write `.harness/verify.cmd` (auto-detection never silently passes when no test runner is found).

```bash
# Strict CI / pre-push (default)
node .harness/verify-loop.mjs --strict

# Override test command explicitly
HARNESS_VERIFY_CMD="cargo test --workspace" node .harness/verify-loop.mjs --strict

# Claude Code Stop-hook mode with per-task state isolation
node .harness/verify-loop.mjs --claude-stop-adapter --task-id task-42

# Clear a tripped breaker after fixing the root cause
node .harness/verify-loop.mjs --reset-breaker
```

### 3. Validate a Multi-Agent Task Graph (`graph`)

Checks missing dependencies, duplicate IDs, and cycles, computes parallel waves + Mermaid output, and with `--strict-gates` verifies every terminal node is topologically downstream of an `evaluator` and approval `gate`:

```bash
node bin/harnesskit.mjs graph /path/to/repo/.harness/graph.json --strict-gates --json
```

### 4. Local Stdio MCP Server (`mcp`)

Starts **read-only by default**, exposing only 4 non-mutating inspection tools (`harness_audit_repo`, `harness_validate_graph`, `harness_validate_subharnesses`, `harness_export_snapshot` in memory):

```bash
# Read-only (default — safe to attach to any agent)
node bin/harnesskit.mjs mcp

# Explicit opt-in to file-writing tools
node bin/harnesskit.mjs mcp --allow-writes
```

### 5. Allowlist-Only Snapshots (`snapshot`)

Exports totals, task IDs, and check status while omitting raw memory/lesson/failure prose by default:

```bash
node bin/harnesskit.mjs snapshot /path/to/repo --stdout --json
# Opt in to raw lesson/failure text:
node bin/harnesskit.mjs snapshot /path/to/repo --include-lessons
```

### 6. Claude Code Plugin

```text
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```

## Exit Code Contract

| Command | `0` | `1` | `2` |
| --- | --- | --- | --- |
| `verify-loop.mjs --strict` | Tests passed | Failure, timeout, unconfigured cmd, or tripped breaker | — |
| `verify-loop.mjs --claude-stop-adapter` | Passed or breaker released (check `status` in `loop-state.<id>.json`) | Fatal/config error | Retry requested (bounded) |
| `graph <file> --strict-gates` | Acyclic + all terminal nodes gated | Cycle, missing dep, or ungated terminal node | — |
| `audit` / `init --dry-run` | Valid execution (inspect JSON payload) | Invalid args or parse error | — |

## What HarnessKit Does NOT Do

- **Does not spawn agents or replace your orchestrator.** `graph` validates dependencies and outputs parallel waves; your coordinator executes them.
- **Does not execute arbitrary project code during `audit`.** Audit inspects configuration, graph validity, and recorded verification artifacts separately.
- **Does not phone home or store secrets.** Zero network calls; local `.harness/operator.local.json` and state files are auto-gitignored and excluded from snapshots.

---

## More Tools

Built by **Hypnotic Assembly LLC**:

- **[HarnessKit Visual HUD](https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/)** — Zero-egress browser viewer for local `.harness/` folders and snapshots
- **[TokenGuard IDE](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide)** — Spend caps, secret/MCP guards, and offline compliance evidence for AI coding tools
- **[LicenseDrift CI](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard)** — GitHub Action for catching dependency license drift

## License

MIT © 2026–2027 Hypnotic Assembly LLC
