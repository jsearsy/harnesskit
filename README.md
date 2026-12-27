# HarnessKit — Repo Agent Harnesses, Verification Loops & DAG Task Graphs

**Audit, quickstart, and enforce Anthropic-style Harness Engineering, Exit-Code-2 Verification Loops, DAG Graphs, and Isolated Multi-Department Sub-Harnesses — in 60 seconds.**

- **Zero runtime dependencies** (pure Node.js 22 ESM, 100% local, zero data egress)
- **Works 3 ways:** Standalone CLI (`harnesskit`), Local Stdio **MCP Server** (`harnesskit mcp` — 11 tools + `.mcpb` release bundle), and Official **Claude Code Plugin** (`plugin/`)
- Published by **Hypnotic Assembly LLC**

---

## Why HarnessKit Exists
Anthropic's 2025–2026 engineering research (*Effective Harnesses for Long-Running Agents*, *Harness Design for Long-Running Application Development*, and *Claude Code Best Practices*) makes three rules crystal clear:
1. **`CLAUDE.md` is a guideline, not a wall.** Non-negotiable rules (*"Never read `.env`"*, *"Don't force-push"*, *"Always pass tests before stopping"*) must live in deterministic harness hooks and `permissions.deny`.
2. **A loop without a circuit-breaker burns your Claude bill.** Exit-code-2 `Stop` hooks enforce real verification — but need oscillation detection and iteration/cost caps so runaway retries halt cleanly.
3. **Adopt progressively (`L4 → L6 → L7`).** Start with a 60-second safety net on Day 1, promote to Builder/Reviewer DAGs when your team grows, and enable isolated department sub-agents with real runtime delegation evidence at org scale.

---

## Progressive Cold-Start (`L4 → L6 → L7`)

### Day 1 — 60-Second Starter Pack (Level 4)
```bash
node harnesskit/bin/harnesskit.mjs quickstart /path/to/your-repo
# Equivalent: node harnesskit/bin/harnesskit.mjs init /path/to/your-repo --tier starter
```
Scaffolds **ONLY** the clean Day-1 safety net:
- `.claude/settings.json` — deterministic `permissions.deny` (`.env*`, `*.pem`, `*.key`, `rm -rf`, `git push --force`) + exit-code-2 `Stop` hook
- `.harness/verify-loop.mjs` — auto-wired to your detected test/lint/typecheck commands with `MAX_ITERATIONS=8` and `MAX_SAME_ERROR=3` oscillation circuit-breaker
- `.harness/progress.md` — concise session handoff ledger
- `.harness/operator.local.json.example` + `.gitignore` entries for `.harness/operator.local.json`, `.harness/.loop-state.json`, and `.harness/hud-snapshot.json` (strict Tier-1 separation: zero personal preferences or private snapshots committed to git)

### Day 7 — Team Graph & Independent Reviewer (Level 6)
```bash
node harnesskit/bin/harnesskit.mjs upgrade /path/to/your-repo --tier team
```
Promotes without clobbering existing customized files, adding `.harness/features.json`, `.harness/init.sh`, `.harness/graph.json`, `.claude/agents/builder.md`, and read-only `.claude/agents/reviewer.md`.

### Day 30 — Org Sub-Harnesses & Enforced Runtime Delegation (Level 7)
```bash
node harnesskit/bin/harnesskit.mjs upgrade /path/to/your-repo --tier org
```
Adds `.harness/failure-log.jsonl`, isolated 5-department sub-harnesses (`engineering`, `product`, `marketing`, `finance`, `compliance`), native `.claude/agents/<dept>.md` sub-agent definitions, and `< 1 KB` `.harness/coordinator-contract.md`.

### Claude Code Plugin Install
```bash
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```
Run `/quickstart` for a zero-jargon Day-1 Level 4 assessment directly inside Claude Code.

---

## Visual HUD — Pin to Taskbar & View Your Private Repo (3 Dead-Simple Ways)

Inspect your real repository's sub-harnesses, isolation walls, 3-tier memory status, and failure-to-gate loop inside the **Zero-Egress HarnessKit HUD PWA** ([Launch HarnessKit HUD](https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/)):

1. **Option 1 (Easiest — Local Laptop):** Open HarnessKit HUD in Chrome or Edge → click **Install App** (pins to your Windows Taskbar or macOS Dock) → click **Pick Local Folder** (zero cloud, live 3-second refresh directly from `.harness/`).
2. **Option 2 (Remote VM / Zero Tokens):** Run `harnesskit snapshot` in your repo to generate a self-contained, gitignored `.harness/hud-snapshot.json`, then drag that file onto the HUD's **Import Snapshot (.json)** button:
   ```bash
   node harnesskit/bin/harnesskit.mjs snapshot /path/to/your-repo
   # Writes gitignored .harness/hud-snapshot.json (NEVER reads .harness/operator.local.json contents)
   ```
3. **Option 3 (GitHub Live Sync):** Enter `owner/repo` inside the HUD (public repos need no token; private repos use a browser-local read-only GitHub PAT stored strictly in `localStorage` that never leaves your browser).

---

## What HarnessKit Audits & Scaffolds (Levels 0 → 7)

| Level | Layer | What HarnessKit Checks & Generates |
| :---: | :--- | :--- |
| **L1** | **Harness — Hands** | Detects TypeScript/Node, Python, Go, Rust, and polyglot `verify_all.sh` / `Makefile` test, typecheck, and lint commands. |
| **L2** | **Harness — Memory, Walls & Hygiene** | Flags hard rules trapped in `CLAUDE.md` / `AGENTS.md`; generates `.claude/settings.json` `permissions.deny`, `.harness/progress.md`, and checks `L2_NO_PERSONAL_LEAK` (flags un-gitignored `.harness/operator.local.json`). |
| **L3** | **Loop — Verifiable Check** | Wires an **exit-code-2 `Stop` hook** (`.harness/verify-loop.mjs`) that feeds failing test/typecheck/lint errors back into the agent loop. |
| **L4** | **Loop — Convergence & Budget Cap** | Tracks normalized error signatures across iterations, tripping the circuit-breaker on repeated identical errors (`MAX_SAME_ERROR=3`), `A→B→A→B` oscillations, or `MAX_ITERATIONS=8`. |
| **L5** | **Graph — Explicit DAG** | Scaffolds `.harness/graph.json` and validates acyclicity + parallel execution waves via Kahn's topological sort + renders a live Mermaid flowchart. |
| **L6** | **Graph — Evaluator & Gates** | Enforces Generator–Evaluator fresh-context separation (`.claude/agents/builder.md` + read-only `.claude/agents/reviewer.md`), bounded `onFail` return edges, and explicit release approval gates. |
| **L7** | **Learning System & Enforced Delegation** | Maintains `.harness/failure-log.jsonl` plus isolated department sub-harnesses verified by `L7_NATIVE_AGENTS_PRESENT` and `L7_RUNTIME_DELEGATION_EVIDENCE`. |

---

## Multi-Department Sub-Harnesses & Runtime Delegation (v1.2.0)
Run an entire company OS inside one monorepo without leaking permissions or settling for paper-only configs:
```bash
# Scaffold engineering, product, marketing, finance & compliance sub-harnesses + native .claude/agents/<dept>.md
node harnesskit/bin/harnesskit.mjs subharness init /path/to/your-repo

# Audit permission isolation, native .claude/agents/<dept>.md, runtime delegation evidence & <2 KB ICM ceilings
node harnesskit/bin/harnesskit.mjs subharness validate /path/to/your-repo

# Write verified task outcomes back to department memory for compounding learning
node harnesskit/bin/harnesskit.mjs subharness log /path/to/your-repo \
  --department product --task "PRD v1.2" --outcome pass --agent-id product --delegated-by coordinator \
  --metric "5/5 cold-start readiness" --lesson "Progressive L4->L6->L7 onboarding cuts Day-1 friction"
```

---

## Included Local MCP Tools (`harnesskit mcp` — 11 Tools)
1. `harness_audit_repo` — Scores any repo (0–100, Level 0–7), detects rule traps, `L2_NO_PERSONAL_LEAK`, `L7_NATIVE_AGENTS_PRESENT`, and `L7_RUNTIME_DELEGATION_EVIDENCE`.
2. `harness_quickstart_repo` — Scaffolds the clean Day-1 L4 Starter Pack with a plain-English 60-second before/after summary and 3-way Visual HUD guide.
3. `harness_upgrade_tier` — Promotes a repo progressively (`starter` → `team` → `org`) without clobbering existing customized files.
4. `harness_scaffold_repo` — Dry-run or scaffold HarnessKit files (supports optional `tier` or full Level 7 core).
5. `harness_validate_graph` — Validates `.harness/graph.json`, detects cycles, computes parallel waves, and returns a Mermaid diagram.
6. `harness_check_convergence` — Evaluates loop convergence vs. stalled/oscillating error signatures.
7. `harness_log_failure` — Logs Level 7 failure-layer attribution and reports recurring bottlenecks.
8. `harness_scaffold_subharnesses` — Scaffolds isolated department sub-harnesses (`engineering`, `product`, `marketing`, `finance`, `compliance`, plus `ceo` via `--preset c-suite`), native `.claude/agents/<dept>.md`, and `.harness/coordinator-contract.md`.
9. `harness_validate_subharnesses` — Verifies cross-department isolation, native `.claude/agents/<dept>.md` presence, runtime delegation evidence in `memory.jsonl`, and `< 2 KB` ICM ceilings.
10. `harness_log_outcome` — Appends structured task outcomes (with optional `agentId` & `delegatedBy`) to department memory and returns rolling pass rates + recent lessons.
11. `harness_export_snapshot` — Exports a self-contained, gitignored `.harness/hud-snapshot.json` matching HarnessKit HUD PWA's `Import Snapshot (.json)` loader without ever reading private `.harness/operator.local.json` contents.

---

## HarnessKit Enterprise Pack ($49 One-Time — Commercial Org License)
Ready to enforce Level 5–7 Harness Engineering & Multi-Department Sub-Harnesses automatically across every pull request?
- **Drop-In GitHub Actions PR Drift Gate** (`harness-drift-gate.yml` + zero-dependency `ci-check.mjs`) — fails PRs that drop `.claude/settings.json` deny walls/Stop hooks, introduce unbacked `CLAUDE.md` rule traps, or break `.harness/graph.json` Evaluator separation.
- **3 Validated Production DAG Execution Graphs:** `soc2-change-gate.graph.json`, `security-review-gan.graph.json`, and `monorepo-overnight-migration.graph.json`.
- **Company-OS Sub-Harness Pack:** Production-hardened `.harness/subharnesses/` contracts with pre-wired approval gates, `< 2 KB` ICM routers, and memory feedback schemas.

👉 **[Get HarnessKit Enterprise Pack — $49 One-Time (Stripe Checkout)](https://buy.stripe.com/eVq6oJ9lQ7rhdKB4NVdfG02)**

---

## Cap Overnight Loop Spend & Redact Secrets (Companion Tool)
HarnessKit caps **iterations and oscillations** inside your repo. When running long-running agent loops overnight across Claude, OpenAI, Gemini, or OpenRouter, pair HarnessKit with **TokenGuard IDE** for **hard dollar-budget caps, local prompt-secret redaction, instruction-bloat audits, and SOC 2 evidence logs**:

- **Free Individual Extension:** [Install TokenGuard IDE on VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide)
- **Team Plan (10 Devs — $49/mo):** [Activate TokenGuard Team](https://buy.stripe.com/28E7sN0Pk5j99uldkrdfG00)
- **Org Plan (40 Devs — $149/mo):** [Activate TokenGuard Org](https://buy.stripe.com/3cIaEZ2XsaDt0XPgwDdfG01)
- **OSS License Protection:** [LicenseDrift CI (GitHub Marketplace)](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard) · [Live Web Scanner](https://licensedrift-ci.cloud.run)

## License
MIT © 2026–2027 Hypnotic Assembly LLC.
