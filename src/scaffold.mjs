/**
 * HarnessKit — Stack-Aware Repo Harness, Loop & Graph Scaffolder.
 *
 * Upgrades any repo from Level 0 to Level 7 in one command by generating:
 *   1. .claude/settings.json — deterministic deny walls + exit-code-2 Stop hook
 *   2. .harness/verify-loop.mjs — verification loop + oscillation circuit-breaker
 *   3. .harness/graph.json — 6-node DAG with parallel branches, fresh evaluator & human gate
 *   4. .harness/features.json, .harness/progress.md, .harness/init.sh — multi-window handoff
 *   5. .harness/failure-log.jsonl — Level 7 failure-layer attribution ledger
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectRepoStack } from './audit.mjs';

function buildVerifyLoopScript(stack) {
  const cmds = [stack.typecheckCommand, stack.lintCommand, stack.testCommand].filter(Boolean);
  const cmdListJson = JSON.stringify(cmds.length ? cmds : ['echo "Configure your test command in .harness/verify-loop.mjs"']);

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

export function scaffoldRepo(repoDir, { dryRun = false, force = false } = {}) {
  const absDir = path.resolve(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const existingSettingsPath = path.join(absDir, '.claude/settings.json');
  let existingSettings = null;
  if (fs.existsSync(existingSettingsPath)) {
    try {
      existingSettings = JSON.parse(fs.readFileSync(existingSettingsPath, 'utf8'));
    } catch {
      existingSettings = null;
    }
  }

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

  const written = [];
  const skipped = [];

  for (const f of filesToWrite) {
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

  return {
    repoDir: absDir,
    dryRun,
    stack,
    written,
    skipped,
  };
}
