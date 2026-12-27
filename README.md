# HarnessKit

Deterministic guardrails, bounded test-verification loops, and dependency-graph checks for AI coding agents. Pure Node.js 22+ ESM, zero runtime dependencies, 100% local.

## The Problem

- **Markdown rules are advisory.** Writing "never read `.env`" or "run tests before finishing" in `CLAUDE.md` does not stop an agent from ignoring it.
- **Unbounded retry loops waste tokens — and naive breakers lie to CI.** An agent stuck on the same failing test spins until stopped, while a hook that exits `0` when giving up tricks CI into thinking checks passed.
- **Scaffolding tools clobber existing config.** Adding agent hooks to a repository with JSONC comments or custom `.claude/settings.json` rules should preserve what you already have.
- **Multi-agent workflows skip verification.** Parallel tasks need an explicit DAG so nothing finishes without passing an independent reviewer and gate.

## What HarnessKit Does

- **Deterministic deny walls:** Merges `.env*` and destructive-command deny rules into `.claude/settings.json` without stripping JSONC comments, trailing commas, or existing rules.
- **Strict verification loop:** Generates `.harness/verify-loop.mjs` with normalized output hashing (so timing/PID jitter still trips oscillation detection), strict non-zero CI exits by default, and a separate `--claude-stop-adapter` mode with per-task state isolation.
- **Task DAG validation:** Checks `.harness/graph.json` for cycles, computes parallel execution waves, outputs Mermaid diagrams, and enforces `--strict-gates` reachability so every terminal task depends on an independent evaluator and approval gate.
- **Read-only-default local MCP server & repo audit:** Inspects a repo's configured vs. verified checks (`harnesskit audit`) and serves read-only tools over stdio (`harnesskit mcp`), requiring explicit `--allow-writes` for mutating tools.

## Quick Start

Requires **Node.js 22+**. No `npm install` needed.

```bash
git clone https://github.com/jsearsy/harnesskit.git
```

### 1. Minimal Setup (2 files, zero ceremony)

Installs only `.claude/settings.json` (JSONC-safe merge) and `.harness/verify-loop.mjs`:

```bash
node harnesskit/bin/harnesskit.mjs init /path/to/your-repo --minimal
```

### 2. Starter Setup

Adds `.harness/progress.md`, `.harness/operator.local.json.example`, and `.gitignore` rules for local state files:

```bash
node harnesskit/bin/harnesskit.mjs quickstart /path/to/your-repo
```

### 3. Team Setup (DAG + Reviewer Agent)

Adds `.harness/graph.json`, `.harness/features.json`, `.harness/init.sh`, and separate builder/reviewer agent definitions without overwriting customized files:

```bash
node harnesskit/bin/harnesskit.mjs upgrade /path/to/your-repo --tier team
```

### Claude Code Plugin

```text
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```

## Usage

### Audit a Repository

Inspects configured guardrails vs. verified execution evidence, checks `.harness/graph.json` for cycles, and scans instruction files for unguarded rules:

```bash
node harnesskit/bin/harnesskit.mjs audit /path/to/your-repo --summary
node harnesskit/bin/harnesskit.mjs audit /path/to/your-repo --json
```

### Run the Verification Loop

Default mode (`--strict`) **always exits non-zero** on test failure, timeout, missing test command, or a tripped circuit breaker — safe for CI and pre-push hooks:

```bash
# Strict CI / pre-push mode (default)
node .harness/verify-loop.mjs --strict

# Override auto-detected test command (or put the command in .harness/verify.cmd)
HARNESS_VERIFY_CMD="cargo test --workspace" node .harness/verify-loop.mjs --strict

# Claude Code Stop-hook mode with isolated per-task state (.harness/loop-state.<id>.json)
node .harness/verify-loop.mjs --claude-stop-adapter --task-id task-42

# Clear a tripped circuit breaker after fixing the root cause
node .harness/verify-loop.mjs --reset-breaker
```

### Validate a Multi-Agent Task Graph

Detects cycles and missing dependencies, prints parallel execution waves, and (with `--strict-gates`) exits `1` if any terminal node bypasses an `evaluator` or `gate`:

```bash
node harnesskit/bin/harnesskit.mjs graph /path/to/your-repo/.harness/graph.json --strict-gates
```

### Run the Local MCP Server

Runs over stdio in **read-only mode** by default (`harness_audit_repo`, `harness_validate_graph`, `harness_validate_subharnesses`, `harness_export_snapshot`):

```bash
# Read-only (default)
node harnesskit/bin/harnesskit.mjs mcp

# Opt in to file-writing tools (init, upgrade, convergence, logging)
node harnesskit/bin/harnesskit.mjs mcp --allow-writes
```

### Export a Local Snapshot

Exports allowlisted totals, task IDs, and check status (omitting raw lesson/issue prose by default):

```bash
node harnesskit/bin/harnesskit.mjs snapshot /path/to/your-repo
# Include raw memory/failure text explicitly:
node harnesskit/bin/harnesskit.mjs snapshot /path/to/your-repo --include-lessons
```

---

## More Tools

Built by **Hypnotic Assembly LLC**:

- **[HarnessKit Visual HUD](https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/)** — Zero-egress browser viewer for local `.harness/` folders and snapshots
- **[TokenGuard IDE](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide)** — Spend caps, secret/MCP guards, and offline compliance evidence for AI coding tools
- **[LicenseDrift CI](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard)** — GitHub Action for catching dependency license drift

## License

MIT © 2026–2027 Hypnotic Assembly LLC
