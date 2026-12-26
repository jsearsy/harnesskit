---
description: Validate .harness/graph.json acyclicity, parallel execution waves, evaluator separation, and render a Mermaid diagram.
---
Inspect `.harness/graph.json` (or the graph JSON path provided by the user) and perform a full Graph Engineering validation:

1. Verify every node has a unique alphanumeric/hyphen/underscore `id` and a valid `type` (`task`, `loop`, `evaluator`, or `gate`).
2. Verify every `dependsOn` target and `onFail` target exists and check for dependency cycles using topological ordering.
3. Flag any `onFail` return edge that lacks a positive integer `maxRetries` cap.
4. Check for best-practice safety controls: at least one independent fresh-context `evaluator` node (Generator-Evaluator separation) and at least one human/release `gate` node.
5. Output:
   - Validation status (`VALID` or `INVALID` with exact errors/warnings)
   - Parallel execution waves (`Wave 1`, `Wave 2`, ...)
   - A clean Mermaid `flowchart LR` diagram showing forward dependencies and bounded `onFail` return paths.
