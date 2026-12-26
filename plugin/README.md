# Repo Harness & Loop-Graph Architect

**Repo Harness & Loop-Graph Architect** helps engineering teams adopt Anthropic's **Harness Engineering, Loop Engineering, and Graph Engineering** patterns across any codebase — directly inside Claude, Cowork, and Claude Code.

Published by **Hypnotic Assembly LLC**.

## What This Plugin Includes

- **Skill — `harness-loop-graph-architect`**: Teaches Claude the full Level 0 to Level 7 agent-harness maturity model, non-deterministic rule trap detection, bounded verification loops with oscillation circuit-breakers, Generator-Evaluator separation, DAG execution graphs, and failure-layer attribution.
- **Command — `audit-harness`**: Scores your repository from 0 to 100 across Levels 0–7 and flags hard rules (such as secret file blocks, migration protections, or mandatory test rules) that are trapped in prose instruction files instead of deterministic deny rules and hooks.
- **Command — `scaffold-harness`**: Guides Claude to generate stack-aware deterministic deny walls, bounded verification loops, multi-session handoff files (`.harness/features.json` and `.harness/progress.md`), a starter `.harness/graph.json` DAG, and a Level 7 `.harness/failure-log.jsonl` ledger.
- **Command — `validate-graph`**: Checks `.harness/graph.json` for dependency cycles, missing retry bounds, Evaluator separation, and release gates, outputting parallel execution waves and a Mermaid diagram.

## Companion Open-Source CLI & Enterprise Tools

- **Full Open-Source CLI & Local MCP Server**: Available in the root of the [HarnessKit GitHub repository](https://github.com/jsearsy/harnesskit).
- **TokenGuard IDE** (Hard dollar-spend caps, local prompt-secret redaction, and SOC 2 provenance logs for overnight loops): [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide)
- **LicenseDrift CI** (Automated OSS license-drift PR guard): [GitHub Marketplace](https://github.com/marketplace/actions/licensedrift-ci-anti-ai-mitnc-1-0-guard)

## License

MIT License — Copyright 2026–2027 Hypnotic Assembly LLC.
