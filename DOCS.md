# Documentation — Repo Harness & Loop-Graph Architect (HarnessKit)

## Included Slash Commands (Claude Directory Plugin)
| Command | Purpose |
| :--- | :--- |
| `/repo-harness-architect:audit-harness` | Scores the active repository from 0–100 across Levels 0–7 and detects non-deterministic hard rules trapped in `CLAUDE.md` / `AGENTS.md`. |
| `/repo-harness-architect:scaffold-harness` | Guides generation of deterministic deny walls, exit-code-2 verification stop hooks, `.harness/graph.json`, `.harness/features.json`, `.harness/progress.md`, and `.harness/failure-log.jsonl`. |
| `/repo-harness-architect:validate-graph` | Validates `.harness/graph.json` for acyclicity, bounded `onFail` retry caps, Generator-Evaluator separation, and release gates, outputting parallel waves and a Mermaid flowchart. |

## Bundled Skill
- **`harness-loop-graph-architect`**: Teaches Levels 0–7 Harness Engineering, Loop Engineering, and Graph Engineering patterns.

## Full Local CLI & Stdio MCP Server (Repo Root)
See [`README.md`](README.md) for running `harnesskit audit`, `harnesskit prove`, `harnesskit init`, `harnesskit verify-hook`, `harnesskit graph`, and `harnesskit mcp` locally with zero external dependencies.
