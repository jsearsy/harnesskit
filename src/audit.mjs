/**
 * HarnessKit — Level 0-7 Repo Harness, Loop & Graph Maturity Auditor.
 *
 * Evaluates any repository against Anthropic's 2025-2026 Harness Engineering,
 * Loop Engineering, and Graph Engineering best practices:
 *   - Detects non-deterministic hard rules trapped in CLAUDE.md / AGENTS.md
 *   - Verifies deterministic PreToolUse / Stop hooks and deny walls
 *   - Checks long-running multi-session handoff files (features.json, progress.md, init.sh)
 *   - Checks convergence circuit-breakers, budget caps, DAG task graphs & Level 7 learning logs
 */

import fs from 'node:fs';
import path from 'node:path';

const HARD_RULE_PATTERNS = [
  {
    id: 'env-read-rule',
    regex: /\b(?:never|do not|don't)\b[^\n]{0,60}(?:(?<!\w)\.env(?:\b|\.)|\b(?:secrets?|credentials?|private keys?)\b)/i,
    rule: 'Blocking .env / secret file access',
    remediation: 'Move into .claude/settings.json permissions.deny (Read(.env*), Edit(.env*)) so the harness enforces it deterministically.',
  },
  {
    id: 'migrations-protect-rule',
    regex: /\b(?:never|do not|don't)\b[^\n]{0,60}\bmigrations?\b/i,
    rule: 'Protecting database migrations',
    remediation: 'Move into .claude/settings.json PreToolUse / permissions.deny for migrations/**.',
  },
  {
    id: 'force-push-rule',
    regex: /\b(?:never|do not|don't)\b[^\n]{0,60}\b(?:force[- ]?push|rm -rf|drop table|reset --hard)\b/i,
    rule: 'Blocking destructive shell/git commands',
    remediation: 'Enforce via .claude/settings.json permissions.deny (Bash(git push --force*), Bash(rm -rf*)).',
  },
  {
    id: 'always-test-rule',
    regex: /\b(?:always|must)\b[^\n]{0,60}\b(?:run tests?|pass tests?|typecheck|tsc|pytest|go test|cargo test|lint)\b/i,
    rule: 'Requiring tests/lint to pass before finishing',
    remediation: 'Enforce via an exit-code-2 Stop hook (.harness/verify-loop.mjs) so the agent cannot stop while checks fail.',
  },
  {
    id: 'always-format-rule',
    regex: /\b(?:always|must)\b[^\n]{0,60}\b(?:format|prettier|eslint|ruff|gofmt|rustfmt)\b/i,
    rule: 'Formatting after every edit',
    remediation: 'Move into a deterministic PostToolUse hook instead of relying on CLAUDE.md compliance.',
  },
];

function safeRead(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function safeJson(filePath) {
  const raw = safeRead(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function detectRepoStack(repoDir) {
  const stack = {
    languages: [],
    testCommand: null,
    lintCommand: null,
    typecheckCommand: null,
    formatCommand: null,
    packageManager: null,
  };

  const pkg = safeJson(path.join(repoDir, 'package.json'));
  if (pkg) {
    stack.languages.push(fs.existsSync(path.join(repoDir, 'tsconfig.json')) ? 'typescript' : 'javascript');
    stack.packageManager = fs.existsSync(path.join(repoDir, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : fs.existsSync(path.join(repoDir, 'yarn.lock'))
        ? 'yarn'
        : 'npm';
    const scripts = pkg.scripts || {};
    if (scripts.test && !/no test specified/i.test(scripts.test)) {
      stack.testCommand = `${stack.packageManager} test`;
    }
    if (scripts.lint) stack.lintCommand = `${stack.packageManager} run lint`;
    if (scripts.typecheck) stack.typecheckCommand = `${stack.packageManager} run typecheck`;
    else if (fs.existsSync(path.join(repoDir, 'tsconfig.json'))) {
      stack.typecheckCommand = 'npx tsc --noEmit';
    }
    if (scripts.format) stack.formatCommand = `${stack.packageManager} run format`;
  }

  if (
    fs.existsSync(path.join(repoDir, 'pyproject.toml')) ||
    fs.existsSync(path.join(repoDir, 'requirements.txt'))
  ) {
    stack.languages.push('python');
    if (!stack.testCommand) stack.testCommand = 'pytest';
    if (!stack.lintCommand) stack.lintCommand = 'ruff check .';
  }

  if (fs.existsSync(path.join(repoDir, 'go.mod'))) {
    stack.languages.push('go');
    if (!stack.testCommand) stack.testCommand = 'go test ./...';
    if (!stack.lintCommand) stack.lintCommand = 'go vet ./...';
  }

  if (fs.existsSync(path.join(repoDir, 'Cargo.toml'))) {
    stack.languages.push('rust');
    if (!stack.testCommand) stack.testCommand = 'cargo test';
    if (!stack.lintCommand) stack.lintCommand = 'cargo clippy -- -D warnings';
  }

  // Polyglot monorepo verification script & Makefile detection (v1.1 field learning)
  const monoScripts = ['verify_all.sh', 'products/verify_all.sh', 'scripts/verify_all.sh'];
  for (const rel of monoScripts) {
    if (fs.existsSync(path.join(repoDir, rel))) {
      if (!stack.languages.includes('polyglot')) stack.languages.push('polyglot');
      if (!stack.testCommand) stack.testCommand = `bash ${rel}`;
      break;
    }
  }
  const makefile = safeRead(path.join(repoDir, 'Makefile'));
  if (makefile && /^test:/m.test(makefile)) {
    if (!stack.testCommand) stack.testCommand = 'make test';
  }

  return stack;
}

export function scanInstructionRuleTraps(repoDir) {
  const candidates = [
    'CLAUDE.md',
    'AGENTS.md',
    'GEMINI.md',
    '.cursorrules',
    '.github/copilot-instructions.md',
  ];
  const files = [];
  const traps = [];

  for (const rel of candidates) {
    const full = path.join(repoDir, rel);
    const content = safeRead(full);
    if (content === null) continue;
    const bytes = Buffer.byteLength(content, 'utf8');
    files.push({ file: rel, bytes, bloated: bytes > 4096 });

    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const p of HARD_RULE_PATTERNS) {
        if (p.regex.test(line)) {
          traps.push({
            id: p.id,
            file: rel,
            line: i + 1,
            rule: p.rule,
            excerpt: line.trim().slice(0, 120),
            remediation: p.remediation,
          });
        }
      }
    }
  }

  return { files, traps };
}

export function auditRepo(repoDir) {
  const absDir = path.resolve(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const { files: instructionFiles, traps: ruleTraps } = scanInstructionRuleTraps(absDir);

  const claudeSettings =
    safeJson(path.join(absDir, '.claude/settings.json')) ||
    safeJson(path.join(absDir, '.claude/settings.local.json'));

  const denyRules = claudeSettings?.permissions?.deny || [];
  const hooks = claudeSettings?.hooks || {};
  const hasEnvDeny = denyRules.some((r) => /\.env/i.test(String(r)));
  const hasDestructiveDeny = denyRules.some((r) => /rm -rf|push --force|reset --hard/i.test(String(r)));
  const hasPreOrPostHook = Boolean(hooks.PreToolUse?.length || hooks.PostToolUse?.length);
  const hasStopHook = Boolean(hooks.Stop?.length);

  const verifyScriptPath = path.join(absDir, '.harness/verify-loop.mjs');
  const verifyScript = safeRead(verifyScriptPath);
  const hasCircuitBreaker = Boolean(
    verifyScript &&
      (/maxConsecutive|oscillat|circuit.?breaker|STOP_HOOK_BLOCK_CAP/i.test(verifyScript) ||
        claudeSettings?.env?.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP)
  );
  const hasBudgetGuard = Boolean(
    verifyScript && /TOKEN_?GUARD|BUDGET|MAX_COST|MAX_ITERATIONS/i.test(verifyScript)
  );

  const hasFeaturesFile = fs.existsSync(path.join(absDir, '.harness/features.json'));
  const hasProgressFile =
    fs.existsSync(path.join(absDir, '.harness/progress.md')) ||
    fs.existsSync(path.join(absDir, 'claude-progress.txt'));
  const hasInitScript =
    fs.existsSync(path.join(absDir, '.harness/init.sh')) ||
    fs.existsSync(path.join(absDir, 'init.sh'));

  const graphJson = safeJson(path.join(absDir, '.harness/graph.json'));
  const hasGraph = Boolean(graphJson && Array.isArray(graphJson.nodes) && graphJson.nodes.length >= 2);
  const hasEvaluatorAndGates = Boolean(
    hasGraph &&
      graphJson.nodes.some((n) => n.role === 'evaluator' || n.freshContext === true) &&
      graphJson.nodes.some((n) => n.type === 'gate' || n.onFail)
  );

  const hasFailureLog = fs.existsSync(path.join(absDir, '.harness/failure-log.jsonl'));

  const checks = [
    {
      level: 1,
      id: 'L1_VERIFIABLE_COMMANDS',
      name: 'Runnable test/lint/typecheck commands detected',
      passed: Boolean(stack.testCommand || stack.lintCommand || stack.typecheckCommand),
      points: 10,
      detail: stack.testCommand || stack.lintCommand || 'No automated test/lint command found in project manifest.',
    },
    {
      level: 2,
      id: 'L2_DETERMINISTIC_WALLS',
      name: 'Deterministic deny walls (.env & destructive commands)',
      passed: hasEnvDeny && hasDestructiveDeny,
      points: 15,
      detail:
        hasEnvDeny && hasDestructiveDeny
          ? `${denyRules.length} deny rule(s) configured in .claude/settings.json`
          : 'Missing .claude/settings.json permissions.deny for .env* and destructive shell commands.',
    },
    {
      level: 2,
      id: 'L2_SESSION_MEMORY',
      name: 'Multi-window session handoff (features.json, progress.md, init.sh)',
      passed: hasFeaturesFile && hasProgressFile && hasInitScript,
      points: 15,
      detail:
        hasFeaturesFile && hasProgressFile && hasInitScript
          ? 'Anthropic long-running handoff protocol files present'
          : 'Missing one or more of .harness/features.json, .harness/progress.md, .harness/init.sh.',
    },
    {
      level: 3,
      id: 'L3_STOP_HOOK_LOOP',
      name: 'Exit-code-2 Stop hook verification loop',
      passed: hasStopHook,
      points: 15,
      detail: hasStopHook
        ? 'Stop hook configured to verify work before agent ends turn'
        : 'No Stop hook in .claude/settings.json — agent decides for itself when it is done.',
    },
    {
      level: 4,
      id: 'L4_CONVERGENCE_AND_BUDGET',
      name: 'Loop convergence circuit-breaker & cost/iteration cap',
      passed: hasCircuitBreaker && hasBudgetGuard,
      points: 15,
      detail:
        hasCircuitBreaker && hasBudgetGuard
          ? 'Oscillation/circuit-breaker and budget guard active'
          : 'Missing loop circuit-breaker or cost/iteration cap (risk of runaway token burn).',
    },
    {
      level: 5,
      id: 'L5_EXECUTION_GRAPH',
      name: 'Explicit DAG task graph (.harness/graph.json)',
      passed: hasGraph,
      points: 10,
      detail: hasGraph
        ? `${graphJson.nodes.length} typed nodes declared in .harness/graph.json`
        : 'No .harness/graph.json DAG declared for multi-step or parallel agent work.',
    },
    {
      level: 6,
      id: 'L6_EVALUATOR_AND_GATES',
      name: 'Fresh-context evaluator & failure return paths',
      passed: hasEvaluatorAndGates,
      points: 10,
      detail: hasEvaluatorAndGates
        ? 'Independent evaluator node and onFail/gate controls configured'
        : 'Graph lacks an independent fresh-context evaluator or explicit failure return/gate routes.',
    },
    {
      level: 7,
      id: 'L7_FAILURE_ATTRIBUTION',
      name: 'Level 7 failure-layer attribution ledger (.harness/failure-log.jsonl)',
      passed: hasFailureLog,
      points: 10,
      detail: hasFailureLog
        ? 'Structured failure-layer ledger present for iterative harness hardening'
        : 'Missing .harness/failure-log.jsonl to attribute failures by layer (prompt/context/harness/loop/graph).',
    },
  ];

  // Penalty for hard rules trapped in non-deterministic CLAUDE.md when hooks/deny aren't backing them
  const unbackedTraps = ruleTraps.filter((t) => {
    if (t.id === 'env-read-rule') return !hasEnvDeny;
    if (t.id === 'force-push-rule') return !hasDestructiveDeny;
    if (t.id === 'always-test-rule') return !hasStopHook;
    if (t.id === 'always-format-rule') return !hasPreOrPostHook;
    return true;
  });

  const rawScore = checks.reduce((sum, c) => sum + (c.passed ? c.points : 0), 0);
  const trapPenalty = Math.min(15, unbackedTraps.length * 5);
  const score = Math.max(0, rawScore - trapPenalty);

  // Determine highest contiguous maturity level (0-7)
  let maturityLevel = 0;
  for (let lvl = 1; lvl <= 7; lvl++) {
    const levelChecks = checks.filter((c) => c.level === lvl);
    if (levelChecks.every((c) => c.passed)) {
      maturityLevel = lvl;
    } else {
      break;
    }
  }

  const levelNames = [
    'Level 0 — Chat (No Harness)',
    'Level 1 — Harness: Hands',
    'Level 2 — Harness: Memory & Walls',
    'Level 3 — Loop: Verifiable Check',
    'Level 4 — Loop: Convergent & Budget-Capped',
    'Level 5 — Graph: Explicit DAG Structure',
    'Level 6 — Graph: Evaluator & Failure Gates',
    'Level 7 — Learning System (Failure-Attributed)',
  ];

  return {
    repoDir: absDir,
    stack,
    score,
    maturityLevel,
    maturityLabel: levelNames[maturityLevel],
    checks,
    instructionFiles,
    ruleTraps: unbackedTraps,
    nextAction:
      maturityLevel < 7
        ? 'Run `harnesskit init` (or call MCP tool `harness_scaffold_repo`) to upgrade this repository to Level 7.'
        : 'Repository is at Level 7. Use `harness_check_convergence` and `harness_log_failure` during runs — and pair with TokenGuard IDE for hard dollar-spend caps on overnight loops.',
  };
}

export function formatAuditMarkdown(report) {
  const lines = [
    `# HarnessKit Repo Maturity Audit`,
    ``,
    `- **Repository:** \`${report.repoDir}\``,
    `- **Detected Stack:** ${report.stack.languages.length ? report.stack.languages.join(', ') : 'generic'}`,
    `- **Score:** **${report.score} / 100**`,
    `- **Maturity:** **${report.maturityLabel}**`,
    ``,
    `## Layer-by-Layer Checks (Levels 1–7)`,
    `| Layer | Check | Status | Details |`,
    `| :--- | :--- | :--- | :--- |`,
  ];

  for (const c of report.checks) {
    lines.push(
      `| L${c.level} | ${c.name} | ${c.passed ? 'PASS' : 'MISSING'} | ${c.detail} |`
    );
  }

  if (report.ruleTraps.length > 0) {
    lines.push(``, `## Non-Deterministic Rule Traps in Instruction Files`);
    lines.push(
      `Anthropic's Claude Code best practices warn that prose in \`CLAUDE.md\` is a guideline, not a wall. Move these into deterministic hooks/deny rules:`
    );
    for (const t of report.ruleTraps) {
      lines.push(`- **${t.file}:${t.line}** (${t.rule}): \`${t.excerpt}\` → ${t.remediation}`);
    }
  }

  const bloated = report.instructionFiles.filter((f) => f.bloated);
  if (bloated.length > 0) {
    lines.push(``, `## Context Bloat Warnings (>4 KB)`);
    for (const b of bloated) {
      lines.push(`- \`${b.file}\` is **${(b.bytes / 1024).toFixed(1)} KB** — split task-specific rules into on-demand skills.`);
    }
  }

  lines.push(
    ``,
    `## Recommended Next Step`,
    `${report.nextAction}`,
    ``,
    `> **Overnight Loop Cost Protection:** HarnessKit provides iteration & oscillation circuit-breakers. For hard dollar-budget caps, secret redaction, and SOC 2 prompt audit logs across Claude/OpenAI/OpenRouter, pair with **TokenGuard IDE** (https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide).`
  );

  return lines.join('\n') + '\n';
}
