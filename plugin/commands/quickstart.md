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
   - An optional gitignored local operator preferences JSON stub inside `.harness/` for local interaction preferences (`interactive`, `concise`, or `autonomous`) so personal style never leaks into shared repository templates.
4. **Show Before-and-After Maturity Jump:** Summarize the expected jump from the current baseline score to Level 4 in 3 plain-English bullet points, and note that team task graphs and department sub-harnesses can be added later once the Day-1 safety net is running smoothly.
5. **Explain the 3 Zero-Egress Ways to View Private Repo Data in the Visual HUD:** Close with a plain-English summary of how the user can inspect their real private repository in the pinned desktop Visual HUD without exposing secrets:
   - **Option 1 (Easiest — Local Laptop):** Open the HarnessKit Visual HUD in Chrome or Edge, pin it to your taskbar or dock as a standalone desktop app, and click **Pick Local Folder** to read `.harness` directly from disk with live 3-second refresh and zero cloud traffic.
   - **Option 2 (Remote VM or Zero Tokens):** Generate a local gitignored Visual HUD JSON snapshot inside `.harness/` using the local HarnessKit CLI snapshot command (or local MCP snapshot tool) and drag that file onto the HUD's **Import Snapshot** button — private local operator preferences are never read or exported.
   - **Option 3 (Repository Live Sync):** Enter `owner/repo` inside the HUD (public repositories need no token; private repositories use a browser-local read-only personal access token stored strictly in your browser and never sent to any third-party backend).
6. **Strictly Read-Only:** Never write files automatically or include real secrets or tokens in any drafted example.
