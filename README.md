# HarnessKit — Repo Agent Harnesses, Verification Loops & DAG Task Graphs

**Audit, scaffold, and enforce Anthropic-style Harness Engineering, Exit-Code-2 Verification Loops, and Multi-Agent Execution Graphs in any repository — in 30 seconds.**

- **Zero runtime dependencies** (pure Node.js 22 ESM, 100% local, zero data egress)
- **Works 3 ways:** Standalone CLI (`harnesskit`), Local Stdio **MCP Server** (`harnesskit mcp`), and Official **Claude Code Plugin** (`.claude-plugin/`)
- Published by **Hypnotic Assembly LLC**

---

## Why HarnessKit Exists
Anthropic's 2025–2026 engineering research (*Effective Harnesses for Long-Running Agents*, *Harness Design for Long-Running Application Development*, and *Claude Code Best Practices*) makes three rules crystal clear:
1. **`CLAUDE.md` is a guideline, not a wall.** Non-negotiable rules (*"Never read `.env`"*, *"Don't force-push"*, *"Always pass tests before stopping"*) must live in deterministic harness hooks and `permissions.deny`.
2. **A loop without a circuit-breaker burns your Claude bill.** Exit-code-2 `Stop` hooks enforce real verification — but need oscillation detection and iteration/cost caps so runaway retries halt cleanly.
3. **Promote to a DAG graph only when branches are genuinely independent** — with explicit `onFail` return edges, bounded `maxRetries`, an independent fresh-context **Evaluator** (Generator–Evaluator separation), and a human **Gate**.

---

## Install in 30 Seconds

### Option 1: Official Claude Code Plugin (Recommended)
```bash
/plugin marketplace add jsearsy/harnesskit
/plugin install harnesskit@harnesskit
```
This automatically registers the bundled **`harnesskit` local MCP server** (5 tools) and the **`harness-loop-graph-architect`** skill — zero API keys or `npm install` needed!

### Option 2: Standalone CLI / Local MCP Server
```bash
git clone https://github.com/jsearsy/harnesskit.git
node harnesskit/bin/harnesskit.mjs audit /path/to/your-repo
node harnesskit/bin/harnesskit.mjs init /path/to/your-repo
node harnesskit/bin/harnesskit.mjs graph /path/to/your-repo/.harness/graph.json
```

---

## What HarnessKit Audits & Scaffolds (Levels 0 → 7)

| Level | Layer | What HarnessKit Checks & Generates |
| :---: | :--- | :--- |
| **L1** | **Harness — Hands** | Detects TypeScript/Node, Python, Go, and Rust test, typecheck, and lint commands. |
| **L2** | **Harness — Memory & Walls** | Flags hard rules trapped in `CLAUDE.md` / `AGENTS.md`; generates `.claude/settings.json` `permissions.deny` (`.env*`, private keys, `rm -rf`, `git push --force`) + Anthropic's `.harness/features.json`, `.harness/progress.md`, and `.harness/init.sh`. |
| **L3** | **Loop — Verifiable Check** | Wires an **exit-code-2 `Stop` hook** (`.harness/verify-loop.mjs`) that feeds failing test/typecheck/lint errors back into the agent loop. |
| **L4** | **Loop — Convergence & Budget Cap** | Tracks normalized error signatures across iterations, tripping the circuit-breaker on repeated identical errors (`MAX_SAME_ERROR=3`), `A→B→A→B` oscillations, or `MAX_ITERATIONS=8`. |
| **L5** | **Graph — Explicit DAG** | Scaffolds `.harness/graph.json` and validates acyclicity + parallel execution waves via Kahn's topological sort + renders a live Mermaid flowchart. |
| **L6** | **Graph — Evaluator & Gates** | Enforces Generator–Evaluator fresh-context separation, bounded `onFail` return edges, and explicit release approval gates. |
| **L7** | **Learning System** | Maintains `.harness/failure-log.jsonl` attributing each failure to the exact owning layer (`prompt` \| `context` \| `harness` \| `loop` \| `graph`). |

---

## New in v1.1.0: Multi-Department Sub-Harnesses & Outcome Memory Loops
Run an entire company OS inside one monorepo without leaking permissions or bloating context:
```bash
# Scaffold isolated engineering, marketing, finance & compliance sub-harnesses
node harnesskit/bin/harnesskit.mjs subharness init /path/to/your-repo

# Audit permission boundaries, <2 KB ICM context ceilings & JSONL memory logs
node harnesskit/bin/harnesskit.mjs subharness validate /path/to/your-repo

# Write verified task outcomes back to department memory for compounding learning
node harnesskit/bin/harnesskit.mjs subharness log /path/to/your-repo \
  --department marketing --task "Launch Wave 1" --outcome pass \
  --metric "+18 trials" --lesson "Comparison pages outperformed generic posts 4:1"
```

---

## Included Local MCP Tools (`harnesskit mcp` — 8 Tools)
1. `harness_audit_repo` — Scores any repo (0–100, Level 0–7), detects polyglot monorepo `verify_all.sh` / `Makefile` setups, and flags non-deterministic `CLAUDE.md` rule traps.
2. `harness_scaffold_repo` — Dry-run or scaffold the full Level 7 harness, loop, and DAG graph into a repo.
3. `harness_validate_graph` — Validates `.harness/graph.json`, detects cycles, computes parallel waves, and returns a Mermaid diagram.
4. `harness_check_convergence` — Evaluates loop convergence vs. stalled/oscillating error signatures.
5. `harness_log_failure` — Logs Level 7 failure-layer attribution and reports recurring bottlenecks.
6. `harness_scaffold_subharnesses` — Scaffolds isolated department sub-harnesses (`engineering`, `marketing`, `finance`, `compliance`) with `< 2 KB` ICM routers and `memory.jsonl` write-back logs.
7. `harness_validate_subharnesses` — Verifies cross-department isolation (non-engineering read-only on code, `.env*` blocked everywhere) and ICM context budgets.
8. `harness_log_outcome` — Appends structured task outcomes back to department memory and returns rolling pass rates + recent lessons.

---

## HarnessKit Enterprise Pack ($49 One-Time — Commercial Org License · Updated for v1.1!)
Ready to enforce Level 5–7 Harness Engineering & Multi-Department Sub-Harnesses automatically across every pull request?
- **Drop-In GitHub Actions PR Drift Gate** (`harness-drift-gate.yml` + zero-dependency `ci-check.mjs`) — fails PRs that drop `.claude/settings.json` deny walls/Stop hooks, introduce unbacked `CLAUDE.md` rule traps, or break `.harness/graph.json` Evaluator separation.
- **3 Validated Production DAG Execution Graphs:**
  1. `soc2-change-gate.graph.json` (SOC 2 Type II / ISO 42001 change-management DAG with dual approval)
  2. `security-review-gan.graph.json` (Anthropic-style Generator–Evaluator adversarial security review loop)
  3. `monorepo-overnight-migration.graph.json` (Budget-capped parallel multi-package migration DAG)
- **NEW v1.1 Company-OS Sub-Harness Pack:** Production-hardened `.harness/subharnesses/` contracts for **Engineering**, **Marketing**, **Finance**, and **Compliance** with pre-wired approval gates, `< 2 KB` ICM routers, and memory feedback schemas.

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
