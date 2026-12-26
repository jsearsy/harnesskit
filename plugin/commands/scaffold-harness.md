---
description: Design and scaffold Level 7 Harness, Loop & DAG Graph files tailored to the current repository.
---
Upgrade the current repository to Level 7 of the Harness, Loop & Graph Engineering model:

1. First summarize the detected stack (Node/TypeScript, Python, Go, Rust, or generic) and existing test/lint/typecheck commands.
2. Propose and, with the user's confirmation, create or merge the following files without overwriting existing custom logic:
   - Deterministic permission deny rules protecting environment files, private keys, and destructive git/filesystem operations, plus a bounded verification stop hook.
   - A `.harness/graph.json` 6-node DAG (`plan` -> parallel `implement` and `write_tests` -> `verify_loop` -> `fresh_evaluator` -> `release_gate`) with bounded `maxRetries` on every `onFail` edge.
   - Long-running multi-session handoff files: `.harness/features.json` and `.harness/progress.md`.
   - A Level 7 failure-attribution ledger: `.harness/failure-log.jsonl`.
3. Never include real secrets or credentials in any generated file; use placeholder values such as `YOUR_API_KEY` where configuration examples are needed.
4. Re-audit the repository after scaffolding and report the updated maturity score and Mermaid flowchart of `.harness/graph.json`.
