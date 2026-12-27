# Repo Harness & Loop-Graph Architect

**Repo Harness & Loop-Graph Architect** is a read-only architectural advisor that helps engineering teams apply Anthropic's **Harness Engineering, Loop Engineering, and Graph Engineering** patterns across any codebase — directly inside Claude, Cowork, and Claude Code.

Published by **Hypnotic Assembly LLC**.

## What This Plugin Includes

- **Skill — `harness-loop-graph-architect`**: Teaches Claude the Level 0 to Level 7 agent-harness maturity model, non-deterministic rule trap detection, bounded verification loops with oscillation circuit-breakers, Generator-Evaluator separation, DAG execution graphs, and failure-layer attribution.
- **Command — `quickstart`**: Zero-jargon Day-1 Level 4 Starter assessment that detects your repository's test commands, spots unprotected prose rules, drafts a minimal safety net with an optional gitignored local preferences stub, and walks through the 3 zero-egress ways to inspect your private repository in the pinned desktop Visual HUD (local folder picker, gitignored Visual HUD JSON snapshot import, or browser-local repository sync).
- **Command — `audit-harness`**: Read-only audit that scores your repository from 0 to 100 across Levels 0–7 and flags hard rules (such as secret file protections, migration boundaries, or mandatory test checks) trapped in prose instruction files.
- **Command — `scaffold-harness`**: Generates a tailored, review-ready blueprint (`.harness/graph.json` DAG, `.harness/features.json`, `.harness/progress.md`, `.harness/failure-log.jsonl`, and recommended permission/verification specifications) without making automatic changes to your machine or workspace configuration.
- **Command — `validate-graph`**: Validates `.harness/graph.json` for dependency cycles, missing retry bounds, Evaluator separation, and release gates, outputting parallel execution waves and a Mermaid diagram.
- **Command — `design-subharnesses`**: Drafts a read-only multi-department sub-harness blueprint (`engineering`, `product`, `marketing`, `finance`, and `compliance`) with isolated file boundaries, scoped specialist personas, approval gates, and append-only memory feedback logs.

## Privacy & Safety

This plugin contains only Markdown guidance and runs strictly inside your Claude session. It makes zero network calls, stores no personal data, executes no external code, and never modifies repository or host configuration files automatically.

## Source Repository

Source code, documentation, and issue tracking are hosted at [github.com/jsearsy/harnesskit](https://github.com/jsearsy/harnesskit).

## License

MIT License — Copyright 2026–2027 Hypnotic Assembly LLC.
