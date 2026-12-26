---
description: Draft a read-only Level 7 Harness, Loop & DAG Graph blueprint tailored to the current repository.
---
Draft a strictly read-only Level 7 Harness, Loop & Graph Engineering blueprint tailored to the current repository:

1. Inspect the repository manifests (read-only) to summarize the detected languages (Node/TypeScript, Python, Go, Rust, or generic) and existing test, lint, and typecheck commands.
2. Output **review-ready blueprint snippets** in your response without altering any repository or host configuration files:
   - A recommended deterministic permission boundary list and bounded verification check specification for the user to review and apply manually.
   - A tailored `.harness/graph.json` 6-node DAG (`plan` -> parallel `implement` and `write_tests` -> `verify_loop` -> `fresh_evaluator` -> `release_gate`) with bounded `maxRetries` on every `onFail` edge.
   - Starter templates for `.harness/features.json`, `.harness/progress.md`, and `.harness/failure-log.jsonl`.
3. Never include real secrets or tokens in any drafted example; use clear placeholder text where configuration examples are needed.
4. Keep this command strictly read-only: output the drafted templates as Markdown code blocks for the user to review and save manually.
5. Render a Mermaid `flowchart LR` diagram of the proposed execution graph.
