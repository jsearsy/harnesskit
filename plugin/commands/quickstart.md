---
description: Run a read-only 60-second Day-1 Level 4 Starter assessment and draft a minimal safety net for the active repository.
---
Guide the user through a clean, zero-jargon **Day-1 Level 4 Starter** onboarding for the active repository without modifying any files automatically:

1. **Detect Stack (Read-Only):** Inspect repository manifests to identify the primary language runtime (JavaScript/TypeScript, Python, Go, Rust, or generic) and existing test, typecheck, or lint checks.
2. **Spot Unprotected Prose Rules:** Check workspace instruction notes for critical rules written only as plain text (such as blocking secret environment files, blocking destructive version-control commands, or requiring tests to pass before finishing) and explain in plain English why those belong in deterministic enforcement rather than prose alone.
3. **Draft the Minimal Level 4 Starter Blueprint (Review-Ready):** Output concise, copy-ready Markdown snippets covering ONLY the Day-1 essentials:
   - Deterministic file-access and destructive-command deny boundaries (covering environment files, private keys, force pushes, and hard resets).
   - A bounded verification check specification wired to the repository's detected test suite with an oscillation stop after 3 repeated identical failures or 8 total retries.
   - A short `.harness/progress.md` session handoff ledger so multi-window work starts cleanly.
   - An optional gitignored `.harness/operator.local.json` example stub for local interaction preferences (`interactive`, `concise`, or `autonomous`) so personal style never leaks into shared repository templates.
4. **Show Before-and-After Maturity Jump:** Summarize the expected jump from the current baseline score to Level 4 in 3 plain-English bullet points, and note that team task graphs and department sub-harnesses can be added later once the Day-1 safety net is running smoothly.
5. **Strictly Read-Only:** Never write files automatically or include real secrets or tokens in any drafted example.
