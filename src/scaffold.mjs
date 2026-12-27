/**
 * HarnessKit v1.2 — Stack-Aware Progressive Repo Harness, Loop & Graph Scaffolder.
 *
 * Supports progressive disclosure:
 *   - Day 1 (L4 Starter — `quickstart` / `init --tier starter`):
 *       .claude/settings.json, .harness/verify-loop.mjs, .harness/progress.md,
 *       .harness/operator.local.json.example, .gitignore entry for .harness/operator.local.json
 *   - Day 7 (L6 Team — `upgrade --tier team`):
 *       Adds .harness/features.json, .harness/init.sh, .harness/graph.json,
 *       .claude/agents/builder.md, and read-only .claude/agents/reviewer.md
 *   - Day 30 (L7 Org — `upgrade --tier org`):
 *       Adds .harness/failure-log.jsonl, multi-department sub-harnesses (engineering, product,
 *       marketing, finance, compliance), native .claude/agents/<dept>.md, and
 *       .harness/coordinator-contract.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { auditRepo, detectRepoStack } from './audit.mjs';
import { DEFAULT_DEPARTMENTS, scaffoldSubharnesses } from './subharness.mjs';

export const VALID_TIERS = ['starter', 'team', 'org'];

const OPERATOR_LOCAL_EXAMPLE = {
  schemaVersion: '1.0.0',
  interactionStyle: 'interactive',
  confirmBeforeDestructive: true,
  preferredQuestionFormat: 'multiple-choice',
  defaultNotificationChannel: 'terminal',
};

function buildVerifyLoopScript(stack) {
  const cmds = [stack.typecheckCommand, stack.lintCommand, stack.testCommand].filter(Boolean);
  const cmdListJson = JSON.stringify(
    cmds.length ? cmds : ['echo "Configure your test command in .harness/verify-loop.mjs"']
  );

  return `#!/usr/bin/env node
/**
 * HarnessKit — Deterministic Exit-Code-2 Stop-Hook Verification Loop
 * with Oscillation Circuit-Breaker & Budget Protection.
 *
 * Wired into .claude/settings.json -> hooks.Stop.
 * Exit 0 = verified (agent may stop) or circuit-breaker tripped (prevent token burn).
 * Exit 2 = verification failed (feeds structured diagnostics back into the agent loop).
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COMMANDS = ${cmdListJson};
const MAX_ITERATIONS = Number(process.env.HARNESS_MAX_ITERATIONS || 8);
const MAX_SAME_ERROR = Number(process.env.HARNESS_MAX_SAME_ERROR || 3);
const STATE_PATH = path.resolve('.harness/.loop-state.json');

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return Array.isArray(s.iterations) ? s : { iterations: [] };
  } catch {
    return { iterations: [] };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\\n');
}

function sigOf(cmd, out) {
  const norm = (cmd + '::' + String(out || '').replace(/\\d+\\s*ms/g, '<ms>').replace(/\\s+/g, ' ').trim()).slice(0, 600);
  return createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

for (const cmd of COMMANDS) {
  try {
    execSync(cmd, { stdio: 'pipe', encoding: 'utf8', timeout: 120000 });
  } catch (err) {
    const out = [err.stdout, err.stderr, err.message].filter(Boolean).join('\\n').slice(-2000);
    const sig = sigOf(cmd, out);
    const state = loadState();
    state.iterations.push({ at: new Date().toISOString(), command: cmd, signature: sig });
    state.iterations = state.iterations.slice(-25);
    saveState(state);

    const sigs = state.iterations.map((i) => i.signature);
    let same = 0;
    for (let i = sigs.length - 1; i >= 0 && sigs[i] === sig; i--) same++;
    const oscillating =
      sigs.length >= 4 &&
      sigs[sigs.length - 1] === sigs[sigs.length - 3] &&
      sigs[sigs.length - 2] === sigs[sigs.length - 4] &&
      sigs[sigs.length - 1] !== sigs[sigs.length - 2];

    if (same >= MAX_SAME_ERROR || oscillating || state.iterations.length >= MAX_ITERATIONS) {
      console.error(
        \`[HarnessKit Circuit Breaker] Stopping loop to protect token budget (attempts=\${state.iterations.length}, same=\${same}, oscillating=\${oscillating}).\\n\` +
        \`Tip: Pair with TokenGuard IDE for hard dollar-spend caps on overnight loops.\\n\` +
        \`Last failed command: \${cmd}\\n\${out}\`
      );
      process.exit(0); // Release turn so human can intervene instead of burning budget
    }

    console.error(
      \`[HarnessKit Stop Hook] Verification failed on "\${cmd}" (attempt \${state.iterations.length}/\${MAX_ITERATIONS}, sig \${sig}). Fix the errors below before ending your turn:\\n\\n\${out}\`
    );
    process.exit(2); // Claude Code harness convention: exit 2 sends feedback back into the agent loop
  }
}

saveState({ iterations: [], lastPassedAt: new Date().toISOString() });
process.exit(0);
`;
}

function buildSettingsJson(existingSettings = null) {
  const base = existingSettings && typeof existingSettings === 'object' ? structuredClone(existingSettings) : {};
  base.permissions = base.permissions || {};
  const existingDeny = Array.isArray(base.permissions.deny) ? base.permissions.deny : [];
  const requiredDeny = [
    'Read(.env)',
    'Read(.env.*)',
    'Edit(.env)',
    'Edit(.env.*)',
    'Read(**/*.pem)',
    'Read(**/*.key)',
    'Bash(rm -rf /*)',
    'Bash(git push --force*)',
    'Bash(git reset --hard*)',
  ];
  base.permissions.deny = [...new Set([...existingDeny, ...requiredDeny])];

  base.env = {
    ...(base.env || {}),
    CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: base.env?.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP || '8',
    HARNESS_MAX_ITERATIONS: base.env?.HARNESS_MAX_ITERATIONS || '8',
    HARNESS_MAX_SAME_ERROR: base.env?.HARNESS_MAX_SAME_ERROR || '3',
  };

  base.hooks = base.hooks || {};
  const stopCmd = 'node .harness/verify-loop.mjs';
  const existingStop = Array.isArray(base.hooks.Stop) ? base.hooks.Stop : [];
  const hasOurStop = JSON.stringify(existingStop).includes(stopCmd);
  if (!hasOurStop) {
    existingStop.push({
      hooks: [
        {
          type: 'command',
          command: stopCmd,
        },
      ],
    });
  }
  base.hooks.Stop = existingStop;

  return JSON.stringify(base, null, 2) + '\n';
}

function buildGraphJson(stack) {
  const verifyCmd = stack.testCommand || stack.lintCommand || 'npm test';
  return (
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        name: 'repo-delivery-graph',
        description:
          'Anthropic Level 5-6 DAG execution graph with parallel workstreams, exit-code-2 verification loop, independent fresh-context evaluator, and human release gate.',
        sharedState: ['.harness/features.json', '.harness/progress.md', '.harness/failure-log.jsonl'],
        budgetPolicy: {
          maxLoopIterations: 8,
          maxSameErrorRetries: 3,
          recommendedCostFirewall: 'TokenGuard IDE (https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide)',
        },
        nodes: [
          {
            id: 'plan',
            type: 'task',
            title: 'Decompose feature & update features.json',
            dependsOn: [],
            outputs: ['.harness/features.json'],
          },
          {
            id: 'implement',
            type: 'task',
            title: 'Implement scoped change on isolated branch',
            dependsOn: ['plan'],
            outputs: ['src/'],
          },
          {
            id: 'write_tests',
            type: 'task',
            title: 'Author unit & regression tests against spec',
            dependsOn: ['plan'],
            outputs: ['test/'],
          },
          {
            id: 'verify_loop',
            type: 'loop',
            title: `Converging verification loop (${verifyCmd})`,
            dependsOn: ['implement', 'write_tests'],
            command: 'node .harness/verify-loop.mjs',
            onFail: 'implement',
            maxRetries: 3,
          },
          {
            id: 'fresh_evaluator',
            type: 'evaluator',
            role: 'evaluator',
            freshContext: true,
            title: 'Independent fresh-context diff & security audit',
            dependsOn: ['verify_loop'],
            onFail: 'implement',
            maxRetries: 2,
          },
          {
            id: 'release_gate',
            type: 'gate',
            title: 'Human approval & atomic merge gate',
            dependsOn: ['fresh_evaluator'],
          },
        ],
      },
      null,
      2
    ) + '\n'
  );
}

function buildInitScript(stack) {
  const lines = [
    '#!/usr/bin/env bash',
    '# HarnessKit — Deterministic Session Boot Script (Anthropic Long-Running Agent Protocol)',
    'set -euo pipefail',
    '',
    'echo "==> Git Status & Recent Commits"',
    'git status -sb 2>/dev/null || true',
    'git log -n 5 --oneline 2>/dev/null || true',
    '',
    'echo "==> Pending Features (.harness/features.json)"',
    'cat .harness/features.json 2>/dev/null || true',
    '',
    'echo "==> Baseline Verification"',
  ];
  if (stack.testCommand) {
    lines.push(stack.testCommand);
  } else {
    lines.push('echo "No test command detected yet — update .harness/init.sh"');
  }
  return lines.join('\n') + '\n';
}

function buildTeamBuilderAgentMd(stack) {
  const verifyCmd = stack.testCommand || stack.lintCommand || 'npm test';
  return `---
name: builder
description: Implements scoped features and regression tests, passing the deterministic verification loop before handoff.
tools: Read, Edit, Write, MultiEdit, Bash, Grep, Glob
disallowedTools: NotebookEdit
model: inherit
---

# Team Builder Sub-Agent

You implement scoped deliverables cleanly on the active branch.

## Protocol
1. Read \`.harness/features.json\` and \`.harness/progress.md\` to confirm the exact active task.
2. Implement the change and matching unit/regression tests without reading or printing \`.env*\` secrets.
3. Run \`${verifyCmd}\` (or \`node .harness/verify-loop.mjs\`) and confirm zero regressions.
4. Append a concise handoff entry to \`.harness/progress.md\` and pass the diff to the independent \`reviewer\` sub-agent.
`;
}

function buildTeamReviewerAgentMd() {
  return `---
name: reviewer
description: Independent read-only fresh-context reviewer auditing diffs for security, regressions, and spec adherence.
tools: Read, Grep, Glob
disallowedTools: Edit, Write, MultiEdit, NotebookEdit, Bash
model: inherit
---

# Independent Fresh-Context Reviewer Sub-Agent

You are a strictly **read-only** evaluator. Never edit files or run destructive shell commands.

## Audit Checklist
1. Verify every requirement in \`.harness/features.json\` has corresponding test coverage.
2. Check for secret exposure, weakens of \`.claude/settings.json\` deny walls, or un-gitignored \`.harness/operator.local.json\`.
3. Return a clear **APPROVE** or **REQUEST_CHANGES** verdict with concrete file/line findings for the \`builder\` sub-agent.
`;
}

function loadExistingSettings(absDir) {
  const existingSettingsPath = path.join(absDir, '.claude/settings.json');
  if (!fs.existsSync(existingSettingsPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(existingSettingsPath, 'utf8'));
  } catch {
    return null;
  }
}

function ensureGitignoreEntries(absDir, entries, { dryRun = false } = {}) {
  const gitignorePath = path.join(absDir, '.gitignore');
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const existingLines = new Set(existing.split('\n').map((l) => l.trim()));
  const missing = entries.filter((e) => !existingLines.has(e));

  if (missing.length === 0) {
    return { updated: false, rel: '.gitignore' };
  }

  if (!dryRun) {
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    const block = `${prefix}# HarnessKit local personal & runtime state (gitignored)\n${missing.join('\n')}\n`;
    fs.writeFileSync(gitignorePath, existing + block, 'utf8');
  }
  return { updated: true, rel: '.gitignore' };
}

function writeFileSpecs(absDir, fileSpecs, { dryRun = false, force = false } = {}) {
  const written = [];
  const skipped = [];

  for (const f of fileSpecs) {
    const dest = path.join(absDir, f.rel);
    const exists = fs.existsSync(dest);
    if (exists && !force && !f.mergeExisting) {
      skipped.push(f.rel);
      continue;
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.content, 'utf8');
      if (f.executable) {
        fs.chmodSync(dest, 0o755);
      }
    }
    written.push(f.rel);
  }

  return { written, skipped };
}

function buildStarterFileSpecs(absDir, stack) {
  const existingSettings = loadExistingSettings(absDir);
  return [
    {
      rel: '.claude/settings.json',
      content: buildSettingsJson(existingSettings),
      mergeExisting: true,
    },
    {
      rel: '.harness/verify-loop.mjs',
      content: buildVerifyLoopScript(stack),
      executable: true,
    },
    {
      rel: '.harness/progress.md',
      content:
        `# Session Progress Ledger\n\n` +
        `> Append one short note at the end of each coding session so the next window starts cleanly.\n\n` +
        `## Session 0 — Starter Safety Net Enabled\n` +
        `- Enabled secret/destructive command deny walls and self-healing verification loop.\n`,
    },
    {
      rel: '.harness/operator.local.json.example',
      content: JSON.stringify(OPERATOR_LOCAL_EXAMPLE, null, 2) + '\n',
    },
  ];
}

function buildTeamFileSpecs(stack) {
  return [
    {
      rel: '.harness/features.json',
      content:
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            features: [
              {
                id: 'feat-001',
                title: 'Example: replace with your first verifiable deliverable',
                passes: false,
                verificationCommand: stack.testCommand || 'npm test',
              },
            ],
          },
          null,
          2
        ) + '\n',
    },
    {
      rel: '.harness/init.sh',
      content: buildInitScript(stack),
      executable: true,
    },
    {
      rel: '.harness/graph.json',
      content: buildGraphJson(stack),
    },
    {
      rel: '.claude/agents/builder.md',
      content: buildTeamBuilderAgentMd(stack),
    },
    {
      rel: '.claude/agents/reviewer.md',
      content: buildTeamReviewerAgentMd(),
    },
  ];
}

export function quickstartRepo(repoDir, { dryRun = false, force = false } = {}) {
  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const before = auditRepo(absDir);
  const stack = before.stack;
  const { written, skipped } = writeFileSpecs(absDir, buildStarterFileSpecs(absDir, stack), { dryRun, force });
  const gi = ensureGitignoreEntries(
    absDir,
    ['.harness/operator.local.json', '.harness/.loop-state.json', '.harness/hud-snapshot.json'],
    { dryRun }
  );
  if (gi.updated) {
    written.push(gi.rel);
  } else {
    skipped.push(gi.rel);
  }

  const after = dryRun ? null : auditRepo(absDir);

  return {
    repoDir: absDir,
    tier: 'starter',
    dryRun,
    stack,
    written,
    skipped,
    before: {
      maturityLevel: before.maturityLevel,
      maturityLabel: before.maturityLabel,
      score: before.score,
      ruleTrapCount: before.ruleTraps.length,
    },
    after: after
      ? {
          maturityLevel: after.maturityLevel,
          maturityLabel: after.maturityLabel,
          score: after.score,
          ruleTrapCount: after.ruleTraps.length,
        }
      : null,
    nextStep: 'When your team is ready for parallel Builder/Reviewer workflows, run `harnesskit upgrade --tier team`.',
  };
}

export function formatQuickstartSummary(res) {
  const stackName = res.stack.languages.length ? res.stack.languages.join(', ') : 'generic';
  const testDesc = res.stack.testCommand || res.stack.lintCommand || 'no test command detected yet';
  const lines = [
    `HarnessKit 60-Second Quickstart (${res.dryRun ? 'DRY RUN' : 'Starter Pack Ready'})`,
    ``,
    `1. Detected: ${stackName} project (${testDesc}). Found ${res.before.ruleTrapCount} unprotected rule(s) in instruction files.`,
    `2. Protected: Blocked .env/secret reads & destructive git/shell commands, wired an automatic test loop that stops after 3 identical errors or 8 retries, added a session progress ledger, and gitignored optional personal preferences (.harness/operator.local.json).`,
  ];

  if (res.after) {
    lines.push(
      `3. Result: Level ${res.before.maturityLevel} (${res.before.score}/100) -> Level ${res.after.maturityLevel} (${res.after.score}/100) | Unprotected traps: ${res.before.ruleTrapCount} -> ${res.after.ruleTrapCount}.`
    );
  } else {
    lines.push(`3. Preview: Would write ${res.written.length} starter file(s): ${res.written.join(', ')}.`);
  }

  lines.push(
    ``,
    `Next step: ${res.nextStep}`,
    ``,
    `Visual HUD — View Your Private Repo in 30 Seconds (Zero-Egress Taskbar PWA):`,
    `  Open: https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/`,
    `  - Option 1 (Easiest — Local Laptop): Open HarnessKit HUD in Chrome/Edge -> click "Install App" (pins to taskbar) -> click "Pick Local Folder" (zero cloud, live 3s refresh).`,
    `  - Option 2 (Remote VM / No Tokens): Run \`harnesskit snapshot\` -> drag \`.harness/hud-snapshot.json\` into the HUD's "Import Snapshot" button (gitignored by default).`,
    `  - Option 3 (GitHub Live Sync): Enter \`owner/repo\` in the HUD (public = no token; private = browser-local read-only GitHub PAT, never leaves your browser).`
  );
  return lines.join('\n') + '\n';
}

export function upgradeRepo(repoDir, { tier = 'team', departments, preset, dryRun = false, force = false } = {}) {
  const normalizedTier = String(tier || '').trim().toLowerCase();
  if (!VALID_TIERS.includes(normalizedTier)) {
    throw new Error(`Invalid tier "${tier}". Must be one of: ${VALID_TIERS.join(', ')}`);
  }

  if (normalizedTier === 'starter') {
    return quickstartRepo(repoDir, { dryRun, force });
  }

  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const before = auditRepo(absDir);
  const stack = before.stack;
  const written = [];
  const skipped = [];

  // Ensure Starter (L4) files exist without clobbering customized files
  const starterRes = writeFileSpecs(absDir, buildStarterFileSpecs(absDir, stack), { dryRun, force });
  written.push(...starterRes.written);
  skipped.push(...starterRes.skipped);

  const gi = ensureGitignoreEntries(
    absDir,
    ['.harness/operator.local.json', '.harness/.loop-state.json', '.harness/hud-snapshot.json'],
    { dryRun }
  );
  if (gi.updated) written.push(gi.rel);
  else skipped.push(gi.rel);

  // Add Team (L6) files without clobbering existing customized files
  const teamRes = writeFileSpecs(absDir, buildTeamFileSpecs(stack), { dryRun, force });
  written.push(...teamRes.written);
  skipped.push(...teamRes.skipped);

  let nextStep =
    'When your organization is ready for isolated department sub-agents and failure tracking, run `harnesskit upgrade --tier org`.';

  if (normalizedTier === 'org') {
    const orgBase = writeFileSpecs(
      absDir,
      [{ rel: '.harness/failure-log.jsonl', content: '' }],
      { dryRun, force }
    );
    written.push(...orgBase.written);
    skipped.push(...orgBase.skipped);

    const subRes = scaffoldSubharnesses(absDir, {
      departments: departments && departments.length > 0 ? departments : undefined,
      preset,
      dryRun,
      force,
    });
    written.push(...subRes.written);
    skipped.push(...subRes.skipped);

    nextStep =
      'Repository is promoted to Level 7 Org tier. Delegate tasks to .claude/agents/<dept>.md and log real outcomes via `harnesskit subharness log`.';
  }

  const after = dryRun ? null : auditRepo(absDir);

  return {
    repoDir: absDir,
    tier: normalizedTier,
    dryRun,
    stack,
    written,
    skipped,
    before: {
      maturityLevel: before.maturityLevel,
      maturityLabel: before.maturityLabel,
      score: before.score,
    },
    after: after
      ? {
          maturityLevel: after.maturityLevel,
          maturityLabel: after.maturityLabel,
          score: after.score,
          warnings: after.warnings,
        }
      : null,
    nextStep,
  };
}

export function scaffoldRepo(repoDir, { tier = null, dryRun = false, force = false } = {}) {
  if (tier) {
    return upgradeRepo(repoDir, { tier, dryRun, force });
  }

  const absDir = path.resolve(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const existingSettings = loadExistingSettings(absDir);

  const filesToWrite = [
    {
      rel: '.claude/settings.json',
      content: buildSettingsJson(existingSettings),
      mergeExisting: true,
    },
    {
      rel: '.harness/verify-loop.mjs',
      content: buildVerifyLoopScript(stack),
      executable: true,
    },
    {
      rel: '.harness/graph.json',
      content: buildGraphJson(stack),
    },
    {
      rel: '.harness/features.json',
      content:
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            features: [
              {
                id: 'feat-001',
                title: 'Example: replace with your first verifiable deliverable',
                passes: false,
                verificationCommand: stack.testCommand || 'npm test',
              },
            ],
          },
          null,
          2
        ) + '\n',
    },
    {
      rel: '.harness/progress.md',
      content:
        `# Agent Session Progress Ledger\n\n` +
        `> Append one concise handoff entry at the end of every agent session so the next context window starts cleanly.\n\n` +
        `## Session 0 — Harness Initialized\n` +
        `- Initialized Level 7 HarnessKit scaffolding (deny walls, exit-code-2 Stop hook, DAG graph, failure ledger).\n`,
    },
    {
      rel: '.harness/init.sh',
      content: buildInitScript(stack),
      executable: true,
    },
    {
      rel: '.harness/failure-log.jsonl',
      content: '',
    },
  ];

  const { written, skipped } = writeFileSpecs(absDir, filesToWrite, { dryRun, force });
  const gi = ensureGitignoreEntries(
    absDir,
    ['.harness/operator.local.json', '.harness/.loop-state.json', '.harness/hud-snapshot.json'],
    { dryRun }
  );
  if (gi.updated) written.push(gi.rel);
  else skipped.push(gi.rel);

  return {
    repoDir: absDir,
    dryRun,
    stack,
    written,
    skipped,
  };
}
