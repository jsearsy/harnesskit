# HarnessKit Core v1.3.0 — Deterministic Repo Harnesses, Strict Loops & DAG Graphs

**Thin, zero-theater MIT OSS kernel (`$0` forever) for deterministic agent guardrails, strict CI verification loops, acyclic & gate-enforced DAG graphs, and honest Configured-vs-Verified auditing.**

- **Zero runtime dependencies** (pure Node.js 22 ESM, 100% local, zero data egress, Windows CRLF-portable)
- **2-Layer Architecture:**
  - **Layer 1 — `HarnessKit Core v1.3.0` (`$0` Forever, MIT OSS):** Lean, generic engineering primitives for any repository (`--minimal`, strict CI verifier + thin `--claude-stop-adapter`, `graph --strict-gates`, honest `audit`, allowlist-only `snapshot`, read-only-default `mcp`, opt-in `--preset flywheel-org`).
  - **Layer 2 — Regulated Compliance Verticals (Hypnotic Assembly LLC):** Commercial zero-egress compliance packs built atop `HA-EVIDENCE-v1` + `HA-POLICY-SIG-v1` (`Ed25519` air-gapped verification) for regulated B2B engineering & governance teams.
- **Works 3 ways:** Standalone CLI (`harnesskit`), Read-Only-Default Local Stdio **MCP Server** (`harnesskit mcp`, opt-in `--allow-writes`), and Official **Claude Code Plugin** (`plugin/`)

---

## What Changed in `v1.3.0` (Honesty Overhaul)
Hardened directly against real-world systems/game/quant engineering audits (**MELT** + **Traderbot**):
1. **No Graph-Cycle Blindness:** `harnesskit audit` now runs full `validateGraph()` acyclicity & schema validation directly (zero points for broken/cyclic DAGs) and reports **Configured vs. Verified** capabilities separately while scanning nested `**/CONTEXT.md` and `.agents/rules/*.md` files.
2. **Strict CI Verifier vs. Thin Claude Stop-Hook Adapter:** Generated `.harness/verify-loop.mjs` defaults to **`--strict`** mode — ALWAYS exiting non-zero (`1` or `2`) on failure, timeout, missing tests, or tripped circuit-breaker so CI runners are never tricked with `exit 0`. Explicit `--claude-stop-adapter` writes per-task/worktree state (`.harness/loop-state.<taskId>.json` via `--task-id` or `HARNESS_TASK_ID`) with `{ status: "FAILED_BREAKER_TRIPPED", exitReason, fingerprint, treeHash }` and emits Claude's single bounded `exit 0` release signal only in adapter mode. Override verification commands cleanly via `.harness/verify.cmd` or `HARNESS_VERIFY_CMD` (no blind `cargo clippy -- -D warnings` prepending).
3. **Honest Execution Accounting:** `harnesskit subharness validate` separates `assigned`, `attempted`, `blocked`, `delivered` (`outcome === "pass"`), `failed`, `warn`, and `independentlyVerified`. Only **delivered** tasks satisfy `L7_RUNTIME_DELEGATION_EVIDENCE` — blocked entries never inflate execution counts.
4. **Topological Evaluator & Gate Reachability:** `harnesskit graph <file> --strict-gates` verifies every terminal/delivery node is topologically downstream of an independent `evaluator` and approval `gate`/`human_gate`, rejecting disconnected side-branch gates (`exit 1`).
5. **Safe-by-Default Snapshots, MCP & Windows Portability:** `harnesskit snapshot` is **allowlist-only by default** (omitting raw `memory.jsonl` lesson text and `failure-log.jsonl` issue text unless `--include-lessons` is explicitly passed); `harnesskit mcp` defaults to **read-only mode** (requiring explicit `--allow-writes` to expose file-writing tools); `.gitattributes` + LF normalization guarantee 100% Windows/macOS/Linux parity.

---

## Quick Start (Lean & Zero-Theater)

### Option A — Minimal Guardrails Only (2 Files, Zero Ceremony)
```bash
node harnesskit/bin/harnesskit.mjs init /path/to/your-repo --minimal
```
Installs ONLY `.claude/settings.json` (JSONC-safe merge preserving existing rules/hooks + `.env*` / destructive deny walls + `--claude-stop-adapter` Stop hook) and `.harness/verify-loop.mjs`.

### Option B — Day-1 Starter Safety Net (Level 4)
```bash
node harnesskit/bin/harnesskit.mjs quickstart /path/to/your-repo
# Equivalent: node harnesskit/bin/harnesskit.mjs init /path/to/your-repo --tier starter
```
Scaffolds `.claude/settings.json`, `.harness/verify-loop.mjs`, `.harness/progress.md`, `.harness/operator.local.json.example`, and `.gitignore` entries for `.harness/operator.local.json`, `.harness/.loop-state.json`, `.harness/loop-state.*.json`, and `.harness/hud-snapshot.json`.

### Option C — Team DAG Graph & Strict Gate Verification (Level 6)
```bash
node harnesskit/bin/harnesskit.mjs upgrade /path/to/your-repo --tier team
node harnesskit/bin/harnesskit.mjs graph /path/to/your-repo/.harness/graph.json --strict-gates
```
Adds `.harness/features.json`, `.harness/init.sh`, `.harness/graph.json`, `.claude/agents/builder.md`, and read-only `.claude/agents/reviewer.md` without clobbering customized files.

### Option D — Opt-In Multi-Department Org Scaffold (`--preset flywheel-org`)
```bash
node harnesskit/bin/harnesskit.mjs init /path/to/your-repo --preset flywheel-org
```
Explicitly opts into the full multi-department sub-harness layout (`ceo`, `engineering`, `product`, `marketing`, `finance`, `compliance`), native `.claude/agents/<dept>.md` definitions, `< 1 KB` `.harness/coordinator-contract.md`, and `docs/executive/PROPOSAL_TEMPLATE.md`.

### Custom Verification Override (CI vs. Claude Stop Hook)
```bash
# Strict CI / pre-push (default — ALWAYS exits non-zero on failure, timeout, or tripped breaker)
node .harness/verify-loop.mjs --strict

# Override auto-detected commands via env var or .harness/verify.cmd
HARNESS_VERIFY_CMD="cargo test --workspace" node .harness/verify-loop.mjs --strict

# Claude Stop-hook adapter with isolated per-task state (.harness/loop-state.task-42.json)
node .harness/verify-loop.mjs --claude-stop-adapter --task-id task-42
```

### Claude Code Plugin Install
```bash
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```

---

## Visual HUD & Allowlist-Only Snapshots

Inspect your repository inside the **Zero-Egress HarnessKit HUD PWA** ([Launch HarnessKit HUD](https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/)):
1. **Local Laptop:** Open HarnessKit HUD in Chrome/Edge → **Install App** → **Pick Local Folder** (zero cloud, live local read from `.harness/`).
2. **Remote VM / Allowlist-Only Snapshot:**
   ```bash
   # Default: allowlist-only (exports totals, task/CDR IDs, maturity/verified counts; omits raw lesson/issue prose)
   node harnesskit/bin/harnesskit.mjs snapshot /path/to/your-repo

   # Opt-in: include raw memory.jsonl lessons and failure-log.jsonl issue prose
   node harnesskit/bin/harnesskit.mjs snapshot /path/to/your-repo --include-lessons
   ```
3. **GitHub Live Sync:** Enter `owner/repo` inside the HUD (public repos need no token; private repos use a browser-local read-only PAT in `localStorage`).

---

## Read-Only-Default Local MCP Server (`harnesskit mcp`)

By default, `harnesskit mcp` runs in **read-only mode**, exposing ONLY non-mutating inspection tools:
1. `harness_audit_repo` — Audits repo maturity, Configured vs. Verified capabilities, DAG acyclicity/gate reachability, nested ICM traps, and delivered-only delegation evidence.
2. `harness_validate_graph` — Validates `.harness/graph.json` acyclicity, parallel waves, Mermaid output, and optional `strictGates` reachability.
3. `harness_validate_subharnesses` — Verifies cross-department isolation, native `.claude/agents/<dept>.md`, `< 2 KB` ICM ceilings, and delivered-only delegation accounting.
4. `harness_export_snapshot` — Returns allowlist-only HUD snapshot JSON in memory (`writeFile` defaults to `false` and `writeFile=true` is blocked in read-only mode).

To explicitly enable file-writing MCP tools (`harness_quickstart_repo`, `harness_upgrade_tier`, `harness_scaffold_repo`, `harness_check_convergence`, `harness_log_failure`, `harness_scaffold_subharnesses`, `harness_log_outcome`, and disk-writing snapshots):
```bash
node harnesskit/bin/harnesskit.mjs mcp --allow-writes
```

---

## Layer-2 Compliance & Governance Verticals (Hypnotic Assembly LLC)

`HarnessKit Core` is **free MIT open source forever (`$0`)** — we do not charge for generic scaffolding. Organizations running regulated AI engineering workflows can pair `HarnessKit Core` with our Layer-2 zero-egress compliance products built on **`HA-EVIDENCE-v1`** and **`HA-POLICY-SIG-v1`** (`Ed25519` air-gapped verification):
- **TokenGuard IDE** — Hard dollar-spend caps, `PreToolUse` secret & `mcp-lock.json` guards, and SOC 2 evidence bundles ([VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide))
- **ForgeProof Sovereign Suite** (`AuditProof` · `MergeProof` · `ChangeProof`) — Runs-on-Atlassian zero-egress compliance evidence for Jira & JSM
- **LicenseDrift CI** — Automated OSS license-drift guard ([GitHub Marketplace](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard))

## License
MIT © 2026–2027 Hypnotic Assembly LLC.
