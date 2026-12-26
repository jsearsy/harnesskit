---
description: Draft a Level 7 Harness, Loop & DAG Graph blueprint tailored to the current repository without modifying machine or Claude configuration files.
---
Draft a read-only Level 7 Harness, Loop & Graph Engineering blueprint tailored to the current repository:

1. Inspect the repository manifests (read-only) to summarize the detected languages (Node/TypeScript, Python, Go, Rust, or generic) and existing test, lint, and typecheck commands.
2. Output **review-ready blueprint snippets** in your response (do **not** modify `.claude/settings.json`, global user settings, or install external packages/plugins automatically):
   - A recommended permission deny-list and bounded verification check specification for the user to review and configure manually.
   - A tailored `.harness/graph.json` 6-node DAG (`plan` -> parallel `implement` and `write_tests` -> `verify_loop` -> `fresh_evaluator` -> `release_gate`) with bounded `maxRetries` on every `onFail` edge.
   - Starter templates for `.harness/features.json`, `.harness/progress.md`, and `.harness/failure-log.jsonl`.
3. Never include real secrets or credentials in any example; use placeholder values such as `YOUR_API_KEY`.
4. Keep this command strictly read-only: output the drafted templates as Markdown code blocks for the user to review and save manually rather than modifying repository or system configuration files automatically.
5. Render a Mermaid `flowchart LR` diagram of the proposed execution graph.
