/**
 * HarnessKit v1.2 — Level 0-7 Repo Harness, Loop, Graph & Sub-Harness Maturity Auditor.
 *
 * Evaluates any repository against Anthropic's 2025-2026 Harness Engineering,
 * Loop Engineering, and Graph Engineering best practices:
 *   - Detects non-deterministic hard rules trapped in CLAUDE.md / AGENTS.md
 *   - Verifies deterministic PreToolUse / Stop hooks and deny walls
 *   - Enforces Tier-1 hygiene (L2_NO_PERSONAL_LEAK for .harness/operator.local.json)
 *   - Checks session handoff files, convergence circuit-breakers, budget caps, DAG task graphs
 *   - Checks Level 7 failure-layer attribution, native .claude/agents/<dept>.md, and runtime delegation evidence
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseJsonc } from './jsonc.mjs';
import { validateGraph } from './graph.mjs';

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

const MIN_VERIFY_SCRIPT_BYTES = 200;
const MIN_PROGRESS_BYTES = 40;
const MIN_INSTRUCTION_BYTES = 50;
const ICM_WALK_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '.godot',
  '.venv',
  'venv',
  '__pycache__',
  '.cargo',
  'vendor',
]);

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
    return parseJsonc(raw);
  } catch {
    return null;
  }
}

/**
 * Returns true if a shell command is a hollow no-op (e.g. `true`, `echo ok`,
 * `exit 0`) or an unconfigured HarnessKit sentinel.
 */
export function isNoopShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return true;
  if (/VERIFY_CMD_UNCONFIGURED|Configure your (?:real )?(?:test|verify) command/i.test(trimmed)) {
    return true;
  }
  const parts = trimmed.split(/\s*(?:&&|\|\||;)\s*/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    const p = part.trim();
    return (
      p === 'true' ||
      p === ':' ||
      /^exit\s+0$/i.test(p) ||
      /^echo\b/i.test(p) ||
      /^printf\b/i.test(p) ||
      /^nop$/i.test(p)
    );
  });
}

function extractHookCommands(hookList) {
  if (!Array.isArray(hookList)) return [];
  const cmds = [];
  for (const entry of hookList) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.command === 'string' && entry.command.trim()) {
      cmds.push(entry.command.trim());
    }
    if (Array.isArray(entry.hooks)) {
      for (const inner of entry.hooks) {
        if (inner && typeof inner === 'object' && typeof inner.command === 'string' && inner.command.trim()) {
          cmds.push(inner.command.trim());
        }
      }
    }
  }
  return cmds;
}

function inspectVerifyLoopScript(verifyScript) {
  if (typeof verifyScript !== 'string') {
    return {
      exists: false,
      substantive: false,
      unconfigured: false,
      reason: 'Missing .harness/verify-loop.mjs',
    };
  }
  const bytes = Buffer.byteLength(verifyScript, 'utf8');
  if (bytes < MIN_VERIFY_SCRIPT_BYTES) {
    return {
      exists: true,
      substantive: false,
      unconfigured: false,
      bytes,
      reason: `.harness/verify-loop.mjs is a hollow stub (${bytes} bytes < ${MIN_VERIFY_SCRIPT_BYTES} bytes minimum)`,
    };
  }
  const hasExit2 = /process\.exit\s*\(\s*2\s*\)|\bexit\s+2\b/.test(verifyScript);
  if (!hasExit2) {
    return {
      exists: true,
      substantive: false,
      unconfigured: false,
      bytes,
      reason: '.harness/verify-loop.mjs lacks exit-code-2 enforcement (process.exit(2))',
    };
  }
  if (/const\s+VERIFY_CMD_UNCONFIGURED\s*=\s*true\b/.test(verifyScript)) {
    return {
      exists: true,
      substantive: false,
      unconfigured: true,
      bytes,
      reason: '.harness/verify-loop.mjs has VERIFY_CMD_UNCONFIGURED=true — configure a real verification command',
    };
  }

  const commandsMatch = verifyScript.match(/const\s+COMMANDS\s*=\s*(\[[\s\S]*?\]);/);
  if (commandsMatch) {
    try {
      const parsedCmds = JSON.parse(commandsMatch[1]);
      if (!Array.isArray(parsedCmds) || parsedCmds.length === 0) {
        return {
          exists: true,
          substantive: false,
          unconfigured: true,
          bytes,
          reason: '.harness/verify-loop.mjs has an empty COMMANDS list',
        };
      }
      const realCmds = parsedCmds.filter((c) => !isNoopShellCommand(c));
      if (realCmds.length === 0) {
        return {
          exists: true,
          substantive: false,
          unconfigured: true,
          bytes,
          reason: '.harness/verify-loop.mjs contains only no-op/unconfigured commands (echo/true/exit 0)',
        };
      }
      return { exists: true, substantive: true, unconfigured: false, bytes, commands: realCmds };
    } catch {
      // Fall through to execution check if COMMANDS isn't static JSON
    }
  }

  const hasExecCall = /\b(?:execSync|execFileSync|spawnSync|spawn|exec)\s*\(/.test(verifyScript);
  if (!hasExecCall) {
    return {
      exists: true,
      substantive: false,
      unconfigured: false,
      bytes,
      reason: '.harness/verify-loop.mjs does not execute any real verification command',
    };
  }
  return { exists: true, substantive: true, unconfigured: false, bytes };
}

export function isOperatorLocalIgnored(absDir) {
  const gitignore = safeRead(path.join(absDir, '.gitignore'));
  if (!gitignore) return false;
  const lines = gitignore
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const acceptedPatterns = new Set([
    '.harness/operator.local.json',
    '/.harness/operator.local.json',
    'operator.local.json',
    '.harness/*.local.json',
    '/.harness/*.local.json',
    '*.local.json',
    '.harness/',
    '/.harness/',
    '.harness',
  ]);

  let ignored = false;
  for (const line of lines) {
    if (line === '!.harness/operator.local.json' || line === '!/.harness/operator.local.json') {
      ignored = false;
    } else if (acceptedPatterns.has(line)) {
      ignored = true;
    }
  }
  return ignored;
}

function isFileTrackedInGit(absDir, relPath) {
  if (!fs.existsSync(path.join(absDir, '.git'))) return false;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', relPath], {
      cwd: absDir,
      stdio: 'pipe',
    });
    return true;
  } catch {
    return false;
  }
}

function inspectSubharnessesForAudit(absDir) {
  const baseDir = path.join(absDir, '.harness', 'subharnesses');
  const emptyTotals = {
    assigned: 0,
    attempted: 0,
    blocked: 0,
    delivered: 0,
    failed: 0,
    warn: 0,
    independentlyVerified: 0,
  };
  if (!fs.existsSync(baseDir)) {
    return {
      present: false,
      departments: [],
      missingAgents: [],
      paperOnlyDepartments: [],
      totalExecutedTasks: 0,
      totals: emptyTotals,
    };
  }

  const dirs = fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  if (dirs.length === 0) {
    return {
      present: false,
      departments: [],
      missingAgents: [],
      paperOnlyDepartments: [],
      totalExecutedTasks: 0,
      totals: emptyTotals,
    };
  }

  const missingAgents = [];
  const paperOnlyDepartments = [];
  const totals = { ...emptyTotals };

  for (const dept of dirs) {
    const agentPath = path.join(absDir, '.claude', 'agents', `${dept}.md`);
    if (!fs.existsSync(agentPath)) {
      missingAgents.push(dept);
    }

    const memPath = path.join(baseDir, dept, 'memory.jsonl');
    const raw = safeRead(memPath);
    let delivered = 0;
    if (raw) {
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (!parsed?.task || parsed.task === 'subharness-init') continue;
          const outcome = String(parsed.outcome || '').trim().toLowerCase();
          totals.assigned += 1;
          if (outcome === 'blocked') {
            totals.blocked += 1;
          } else if (outcome === 'pass') {
            totals.attempted += 1;
            totals.delivered += 1;
            delivered += 1;
            const verifier = String(parsed.verifiedBy || parsed.reviewer || parsed.evaluator || '').trim();
            if (
              parsed.independentlyVerified === true ||
              (verifier && verifier !== parsed.agentId && verifier !== dept) ||
              Boolean(parsed.verificationEvidence)
            ) {
              totals.independentlyVerified += 1;
            }
          } else if (outcome === 'fail') {
            totals.attempted += 1;
            totals.failed += 1;
          } else if (outcome === 'warn') {
            totals.attempted += 1;
            totals.warn += 1;
          }
        } catch {
          // Malformed lines handled in validateSubharnesses
        }
      }
    }
    // Honest accounting: ONLY delivered (outcome === "pass") tasks satisfy runtime delegation evidence
    if (delivered === 0) {
      paperOnlyDepartments.push(dept);
    }
  }

  return {
    present: true,
    departments: dirs,
    missingAgents,
    paperOnlyDepartments,
    totalExecutedTasks: totals.delivered,
    totals,
  };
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

  // Respect explicit repo override in .harness/verify.cmd before heuristic detection
  const verifyCmdRaw = safeRead(path.join(repoDir, '.harness/verify.cmd'));
  if (verifyCmdRaw) {
    const overrideLines = verifyCmdRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    if (overrideLines.length > 0 && !isNoopShellCommand(overrideLines[0])) {
      stack.testCommand = overrideLines[0];
    }
  }

  const pkg = safeJson(path.join(repoDir, 'package.json'));
  if (pkg && typeof pkg === 'object') {
    stack.languages.push(fs.existsSync(path.join(repoDir, 'tsconfig.json')) ? 'typescript' : 'javascript');
    stack.packageManager = fs.existsSync(path.join(repoDir, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : fs.existsSync(path.join(repoDir, 'yarn.lock'))
        ? 'yarn'
        : 'npm';
    const scripts = pkg.scripts || {};
    if (!stack.testCommand && scripts.test && !/no test specified/i.test(scripts.test) && !isNoopShellCommand(scripts.test)) {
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
    fs.existsSync(path.join(repoDir, 'requirements.txt')) ||
    fs.existsSync(path.join(repoDir, 'pytest.ini')) ||
    fs.existsSync(path.join(repoDir, 'setup.cfg'))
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
    // Never blindly force `cargo clippy -- -D warnings` (can swallow custom project checks);
    // users can opt in via .harness/verify.cmd or HARNESS_VERIFY_CMD.
  }

  if (fs.existsSync(path.join(repoDir, 'CMakeLists.txt'))) {
    if (!stack.languages.includes('cmake')) stack.languages.push('cmake');
    if (!stack.testCommand) stack.testCommand = 'ctest --test-dir build --output-on-failure';
  }

  if (fs.existsSync(path.join(repoDir, 'project.godot'))) {
    if (!stack.languages.includes('godot')) stack.languages.push('godot');
    if (!stack.testCommand) {
      if (fs.existsSync(path.join(repoDir, 'addons/gut/gut_cmdln.gd'))) {
        stack.testCommand = 'godot --headless -s addons/gut/gut_cmdln.gd -gexit';
      } else if (fs.existsSync(path.join(repoDir, 'addons/gdUnit4/runtest.sh'))) {
        stack.testCommand = 'bash addons/gdUnit4/runtest.sh';
      }
    }
  }

  // Polyglot monorepo verification script detection (v1.1 field learning)
  const monoScripts = ['verify_all.sh', 'products/verify_all.sh', 'scripts/verify_all.sh'];
  for (const rel of monoScripts) {
    if (fs.existsSync(path.join(repoDir, rel))) {
      if (!stack.languages.includes('polyglot')) stack.languages.push('polyglot');
      if (!stack.testCommand) stack.testCommand = `bash ${rel}`;
      break;
    }
  }

  // Custom scripts/test* detection (e.g. game repos / polyglot repos)
  if (!stack.testCommand) {
    const scriptsDir = path.join(repoDir, 'scripts');
    if (fs.existsSync(scriptsDir) && fs.statSync(scriptsDir).isDirectory()) {
      const candidates = fs
        .readdirSync(scriptsDir)
        .filter((f) => /^test(?:\.(?:sh|bash|mjs|js|cjs|py))?$/i.test(f))
        .sort();
      if (candidates.length > 0) {
        const picked = candidates[0];
        if (/\.(?:sh|bash)$/i.test(picked)) stack.testCommand = `bash scripts/${picked}`;
        else if (/\.(?:mjs|js|cjs)$/i.test(picked)) stack.testCommand = `node scripts/${picked}`;
        else if (/\.py$/i.test(picked)) stack.testCommand = `python3 scripts/${picked}`;
        else stack.testCommand = `./scripts/${picked}`;
      }
    }
  }

  const makefile = safeRead(path.join(repoDir, 'Makefile'));
  if (makefile) {
    if (!stack.testCommand && /^test:/m.test(makefile)) {
      stack.testCommand = 'make test';
    } else if (!stack.testCommand && /^check:/m.test(makefile)) {
      stack.testCommand = 'make check';
    }
  }

  const justfile = safeRead(path.join(repoDir, 'justfile')) || safeRead(path.join(repoDir, 'Justfile'));
  if (justfile) {
    if (!stack.testCommand && /^test(?:\s|\(|:)/m.test(justfile)) {
      stack.testCommand = 'just test';
    } else if (!stack.testCommand && /^check(?:\s|\(|:)/m.test(justfile)) {
      stack.testCommand = 'just check';
    }
  }

  return stack;
}

function discoverNestedIcmFiles(repoDir) {
  const discovered = [];
  const maxDepth = 6;
  const maxFiles = 200;

  function walk(dir, depth) {
    if (depth > maxDepth || discovered.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (discovered.length >= maxFiles) break;
      const full = path.join(dir, ent.name);
      const rel = path.relative(repoDir, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        if (ICM_WALK_IGNORE_DIRS.has(ent.name)) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (ent.name === 'CONTEXT.md' || /(?:^|\/)\.agents\/rules\/[^/]+\.md$/i.test(rel)) {
          discovered.push(rel);
        }
      }
    }
  }

  walk(repoDir, 0);
  return discovered;
}

export function scanInstructionRuleTraps(repoDir) {
  const rootCandidates = [
    'CLAUDE.md',
    'AGENTS.md',
    'GEMINI.md',
    '.cursorrules',
    '.github/copilot-instructions.md',
  ];
  const nestedCandidates = discoverNestedIcmFiles(repoDir);
  const candidates = [...new Set([...rootCandidates, ...nestedCandidates])];
  const files = [];
  const traps = [];

  for (const rel of candidates) {
    const full = path.join(repoDir, rel);
    const content = safeRead(full);
    if (content === null) continue;
    const normalized = content.replace(/\r\n/g, '\n');
    const bytes = Buffer.byteLength(content, 'utf8');
    const trimmedBytes = Buffer.byteLength(normalized.trim(), 'utf8');
    files.push({
      file: rel,
      bytes,
      trimmedBytes,
      hollow: trimmedBytes <= MIN_INSTRUCTION_BYTES,
      bloated: bytes > 4096,
    });

    const lines = normalized.split('\n');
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

export function auditRepo(repoDir, { strictGates = false } = {}) {
  const absDir = path.resolve(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const { files: instructionFiles, traps: ruleTraps } = scanInstructionRuleTraps(absDir);

  const claudeSettingsPath = fs.existsSync(path.join(absDir, '.claude/settings.json'))
    ? path.join(absDir, '.claude/settings.json')
    : fs.existsSync(path.join(absDir, '.claude/settings.local.json'))
      ? path.join(absDir, '.claude/settings.local.json')
      : null;
  const claudeSettings = claudeSettingsPath ? safeJson(claudeSettingsPath) : null;
  const settingsUnparseable = Boolean(claudeSettingsPath && !claudeSettings);

  const rawDenyRules = Array.isArray(claudeSettings?.permissions?.deny)
    ? claudeSettings.permissions.deny
    : [];
  const denyRules = rawDenyRules
    .map((r) => String(r || '').trim())
    .filter((r) => r.length >= 5);
  const hooks = claudeSettings?.hooks && typeof claudeSettings.hooks === 'object' ? claudeSettings.hooks : {};

  const hasEnvDeny = denyRules.some((r) => /\.env|secret|\.pem|\.key/i.test(r));
  const hasDestructiveDeny = denyRules.some((r) =>
    /rm\s+-rf|push\s+--force|reset\s+--hard|chmod|chown|mkfs|dd\s+if=|drop\s+table|sudo/i.test(r)
  );
  const hasMinDenyRules = denyRules.length >= 3;

  const allHookCmds = Object.values(hooks).flatMap((list) => extractHookCommands(list));
  const realHookCmds = allHookCmds.filter((c) => !isNoopShellCommand(c));
  const hasAnyRealHook = realHookCmds.length > 0;

  const preOrPostCmds = [
    ...extractHookCommands(hooks.PreToolUse),
    ...extractHookCommands(hooks.PostToolUse),
  ].filter((c) => !isNoopShellCommand(c));
  const hasPreOrPostHook = preOrPostCmds.length > 0;

  const stopHookCmds = extractHookCommands(hooks.Stop);
  const realStopHookCmds = stopHookCmds.filter((c) => !isNoopShellCommand(c));

  const verifyScriptPath = path.join(absDir, '.harness/verify-loop.mjs');
  const verifyScript = safeRead(verifyScriptPath);
  const verifyLoopInfo = inspectVerifyLoopScript(verifyScript);

  const stopReferencesVerifyLoop = realStopHookCmds.some((c) => /verify-loop\.mjs/i.test(c));
  let hasStopHook = false;
  let stopHookDetail = 'No Stop hook in .claude/settings.json — agent decides for itself when it is done.';
  if (realStopHookCmds.length === 0) {
    if (stopHookCmds.length > 0) {
      stopHookDetail = 'Stop hook in .claude/settings.json runs only a no-op/unconfigured command (echo/true/exit 0).';
    }
  } else if (stopReferencesVerifyLoop || verifyLoopInfo.exists) {
    hasStopHook = verifyLoopInfo.substantive;
    stopHookDetail = verifyLoopInfo.substantive
      ? 'Stop hook configured with substantive exit-code-2 verification loop (.harness/verify-loop.mjs)'
      : verifyLoopInfo.reason;
  } else {
    // Custom non-verify-loop Stop hook command (e.g. `bash .harness/verify.sh`)
    const customCmd = realStopHookCmds[0];
    const scriptMatch = customCmd.match(/(?:^|\s)((?:\.\/)?[^\s"']+\.(?:sh|bash|mjs|js|py))\b/);
    if (scriptMatch) {
      const targetScript = safeRead(path.join(absDir, scriptMatch[1]));
      if (!targetScript || Buffer.byteLength(targetScript.trim(), 'utf8') < 50) {
        stopHookDetail = `Stop hook target "${scriptMatch[1]}" is missing or hollow (< 50 bytes).`;
      } else if (/VERIFY_CMD_UNCONFIGURED/.test(targetScript)) {
        stopHookDetail = `Stop hook target "${scriptMatch[1]}" is unconfigured (VERIFY_CMD_UNCONFIGURED).`;
      } else {
        hasStopHook = true;
        stopHookDetail = `Stop hook configured with substantive verification script (${scriptMatch[1]})`;
      }
    } else {
      hasStopHook = true;
      stopHookDetail = 'Stop hook configured to verify work before agent ends turn';
    }
  }

  const hasDeterministicWalls = Boolean(
    claudeSettings && hasEnvDeny && hasDestructiveDeny && hasMinDenyRules && hasAnyRealHook
  );

  const hasCircuitBreaker = Boolean(
    hasStopHook &&
      verifyLoopInfo.substantive &&
      (/maxConsecutive|oscillat|circuit.?breaker|STOP_HOOK_BLOCK_CAP|MAX_SAME_ERROR/i.test(verifyScript || '') ||
        claudeSettings?.env?.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP)
  );
  const hasBudgetGuard = Boolean(
    hasStopHook &&
      verifyLoopInfo.substantive &&
      /TOKEN_?GUARD|BUDGET|MAX_COST|MAX_ITERATIONS/i.test(verifyScript || '')
  );

  const featuresJson = safeJson(path.join(absDir, '.harness/features.json'));
  const hasFeaturesFile = Boolean(
    featuresJson && Array.isArray(featuresJson.features) && featuresJson.features.length > 0
  );

  const progressRaw =
    safeRead(path.join(absDir, '.harness/progress.md')) ??
    safeRead(path.join(absDir, 'claude-progress.txt'));
  const hasProgressFile = Boolean(
    progressRaw !== null && Buffer.byteLength(progressRaw.trim(), 'utf8') >= MIN_PROGRESS_BYTES
  );
  const progressIsHollow = Boolean(progressRaw !== null && !hasProgressFile);

  const initRaw =
    safeRead(path.join(absDir, '.harness/init.sh')) ??
    safeRead(path.join(absDir, 'init.sh'));
  const hasInitScript = Boolean(initRaw !== null && Buffer.byteLength(initRaw.trim(), 'utf8') >= 40);

  const operatorLocalPath = path.join(absDir, '.harness/operator.local.json');
  const hasOperatorLocal = fs.existsSync(operatorLocalPath);
  const operatorLocalIgnored = isOperatorLocalIgnored(absDir);
  const operatorLocalTracked = hasOperatorLocal && isFileTrackedInGit(absDir, '.harness/operator.local.json');
  const hasPersonalLeak = hasOperatorLocal && (!operatorLocalIgnored || operatorLocalTracked);

  const graphPath = path.join(absDir, '.harness/graph.json');
  const graphExists = fs.existsSync(graphPath);
  const graphJson = graphExists ? safeJson(graphPath) : null;
  const graphValidation = graphJson ? validateGraph(graphJson, { strictGates }) : null;
  const hasGraph = Boolean(
    graphValidation &&
      graphValidation.valid &&
      graphValidation.nodeCount >= 2 &&
      (!strictGates || graphValidation.gateReachability.passed)
  );
  const hasEvaluatorAndGates = Boolean(
    hasGraph && graphValidation && graphValidation.gateReachability.passed
  );

  const failureLogPath = path.join(absDir, '.harness/failure-log.jsonl');
  const failureLogRaw = safeRead(failureLogPath);
  let hasFailureLog = false;
  let failureLogDetail =
    'Missing .harness/failure-log.jsonl to attribute failures by layer (prompt/context/harness/loop/graph).';
  if (failureLogRaw !== null) {
    const trimmedLog = failureLogRaw.trim();
    if (trimmedLog.length > 0) {
      const lines = trimmedLog.split(/\r?\n/).filter(Boolean);
      const validLines = lines.filter((line) => {
        try {
          const parsed = JSON.parse(line);
          return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
        } catch {
          return false;
        }
      });
      if (validLines.length > 0) {
        hasFailureLog = true;
        failureLogDetail = `Structured failure-layer ledger present (${validLines.length} valid JSONL record(s))`;
      } else {
        failureLogDetail = '.harness/failure-log.jsonl contains no valid JSONL failure records.';
      }
    } else if (hasDeterministicWalls && hasStopHook && hasCircuitBreaker && hasBudgetGuard) {
      hasFailureLog = true;
      failureLogDetail = 'Structured failure-layer ledger initialized alongside active verification harness';
    } else {
      failureLogDetail =
        '.harness/failure-log.jsonl is an empty stub with no active verification harness (theater check failed).';
    }
  }

  const subharnessAudit = inspectSubharnessesForAudit(absDir);

  const warnings = [];
  if (settingsUnparseable) {
    warnings.push(
      'SETTINGS_PARSE_ERROR: .claude/settings.json exists but could not be parsed as JSON/JSONC.'
    );
  }
  if (graphExists && !graphJson) {
    warnings.push('GRAPH_PARSE_ERROR: .harness/graph.json exists but could not be parsed as JSON.');
  } else if (graphValidation && !graphValidation.valid) {
    warnings.push(`GRAPH_VALIDATION_FAILED: ${graphValidation.errors.join('; ')}`);
  } else if (graphValidation && !graphValidation.gateReachability.passed) {
    const reach = graphValidation.gateReachability;
    const parts = [];
    if (reach.terminalsBypassingEvaluator.length > 0) {
      parts.push(`terminal(s) bypassing evaluator: ${reach.terminalsBypassingEvaluator.join(', ')}`);
    }
    if (reach.terminalsBypassingGate.length > 0) {
      parts.push(`terminal(s) bypassing gate: ${reach.terminalsBypassingGate.join(', ')}`);
    }
    if (reach.disconnectedGates.length > 0) {
      parts.push(`disconnected gate(s): ${reach.disconnectedGates.join(', ')}`);
    }
    if (parts.length > 0) {
      warnings.push(`GRAPH_GATE_BYPASS: ${parts.join('; ')}`);
    }
  }
  for (const inst of instructionFiles) {
    if (inst.hollow) {
      warnings.push(
        `HOLLOW_INSTRUCTION_FILE: ${inst.file} is hollow (${inst.trimmedBytes} bytes <= ${MIN_INSTRUCTION_BYTES} bytes) — provide substantive routing instructions (> 50 bytes, <= 4 KB).`
      );
    } else if (inst.bloated) {
      warnings.push(
        `ICM_BUDGET_EXCEEDED: ${inst.file} is ${(inst.bytes / 1024).toFixed(1)} KB (> 4 KB ICM budget) — split task-specific rules into on-demand skills.`
      );
    }
  }

  const wallsFailureReasons = [];
  if (settingsUnparseable) wallsFailureReasons.push('unparseable .claude/settings.json');
  else if (!claudeSettings) wallsFailureReasons.push('missing .claude/settings.json');
  else {
    if (!hasMinDenyRules) wallsFailureReasons.push(`only ${denyRules.length} deny rule(s) (need >= 3)`);
    if (!hasEnvDeny) wallsFailureReasons.push('no .env/secret deny rule');
    if (!hasDestructiveDeny) wallsFailureReasons.push('no destructive command deny rule');
    if (!hasAnyRealHook) wallsFailureReasons.push('no real configured hooks');
  }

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
      passed: hasDeterministicWalls,
      points: 15,
      detail: hasDeterministicWalls
        ? `${denyRules.length} deny rule(s) and ${realHookCmds.length} active hook(s) configured in .claude/settings.json`
        : `Incomplete deterministic walls in .claude/settings.json (${wallsFailureReasons.join('; ')}).`,
    },
    {
      level: 2,
      id: 'L2_SESSION_MEMORY',
      name: 'Session progress & handoff ledger (.harness/progress.md)',
      passed: hasProgressFile,
      points: 10,
      detail: hasProgressFile
        ? hasFeaturesFile && hasInitScript
          ? 'Full multi-session handoff protocol active (progress.md, features.json, init.sh)'
          : 'Starter session progress ledger present (.harness/progress.md)'
        : progressIsHollow
          ? `.harness/progress.md is hollow (< ${MIN_PROGRESS_BYTES} bytes of content).`
          : 'Missing .harness/progress.md session handoff ledger.',
    },
    {
      level: 2,
      id: 'L2_NO_PERSONAL_LEAK',
      name: 'Tier-1 hygiene (no un-gitignored .harness/operator.local.json)',
      passed: !hasPersonalLeak,
      points: 5,
      detail: !hasOperatorLocal
        ? 'No personal .harness/operator.local.json file present'
        : hasPersonalLeak
          ? '.harness/operator.local.json exists and is NOT ignored in .gitignore (or is tracked in git) — add `.harness/operator.local.json` to .gitignore.'
          : '.harness/operator.local.json is properly gitignored',
    },
    {
      level: 3,
      id: 'L3_STOP_HOOK_LOOP',
      name: 'Exit-code-2 Stop hook verification loop',
      passed: hasStopHook,
      points: 15,
      detail: stopHookDetail,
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
          : 'Missing substantive loop circuit-breaker or cost/iteration cap (risk of runaway token burn).',
    },
    {
      level: 5,
      id: 'L5_EXECUTION_GRAPH',
      name: 'Explicit DAG task graph (.harness/graph.json)',
      passed: hasGraph,
      points: 10,
      detail: hasGraph
        ? `${graphValidation.nodeCount} valid acyclic nodes across ${graphValidation.waveCount} wave(s) verified via validateGraph()`
        : graphExists && !graphJson
          ? 'Unparseable .harness/graph.json (JSON syntax error).'
          : graphValidation && !graphValidation.valid
            ? `Invalid .harness/graph.json: ${graphValidation.errors.join('; ')}`
            : 'No valid .harness/graph.json DAG (>= 2 typed acyclic nodes) declared.',
    },
    {
      level: 6,
      id: 'L6_EVALUATOR_AND_GATES',
      name: 'Fresh-context evaluator & topological gate reachability',
      passed: hasEvaluatorAndGates,
      points: 10,
      detail: hasEvaluatorAndGates
        ? `All ${graphValidation.gateReachability.terminalNodes.length} terminal node(s) topologically downstream of independent evaluator & release gate`
        : !hasGraph
          ? 'Blocked: .harness/graph.json must pass acyclic DAG validation first.'
          : (() => {
              const r = graphValidation.gateReachability;
              const reasons = [];
              if (r.terminalsBypassingEvaluator.length > 0) {
                reasons.push(`bypassing evaluator: ${r.terminalsBypassingEvaluator.join(', ')}`);
              }
              if (r.terminalsBypassingGate.length > 0) {
                reasons.push(`bypassing gate: ${r.terminalsBypassingGate.join(', ')}`);
              }
              if (r.disconnectedGates.length > 0) {
                reasons.push(`disconnected gate(s): ${r.disconnectedGates.join(', ')}`);
              }
              return `Graph gate/evaluator reachability failed (${reasons.join('; ') || 'missing evaluator or gate'}).`;
            })(),
    },
    {
      level: 7,
      id: 'L7_FAILURE_ATTRIBUTION',
      name: 'Level 7 failure-layer attribution ledger (.harness/failure-log.jsonl)',
      passed: hasFailureLog,
      points: 10,
      detail: failureLogDetail,
    },
  ];

  if (hasPersonalLeak) {
    warnings.push(
      'L2_NO_PERSONAL_LEAK: .harness/operator.local.json is not ignored in .gitignore — keep personal preferences strictly gitignored.'
    );
  }

  let subharnessPenalty = 0;
  if (subharnessAudit.present) {
    const nativeAgentsPassed = subharnessAudit.missingAgents.length === 0;
    checks.push({
      level: 7,
      id: 'L7_NATIVE_AGENTS_PRESENT',
      name: 'Native Claude Code sub-agents (.claude/agents/<dept>.md)',
      passed: nativeAgentsPassed,
      points: 0,
      detail: nativeAgentsPassed
        ? `All ${subharnessAudit.departments.length} department sub-harnesses have matching .claude/agents/<dept>.md definitions`
        : `Missing .claude/agents/<dept>.md for: ${subharnessAudit.missingAgents.join(', ')}`,
    });
    if (!nativeAgentsPassed) {
      subharnessPenalty += 10;
    }

    const delegationPassed = subharnessAudit.paperOnlyDepartments.length === 0;
    checks.push({
      level: 7,
      id: 'L7_RUNTIME_DELEGATION_EVIDENCE',
      name: 'Runtime sub-agent delegation evidence (delivered pass outcomes beyond init)',
      passed: delegationPassed,
      severity: 'warning',
      points: 0,
      detail: delegationPassed
        ? `${subharnessAudit.totalExecutedTasks} delivered task(s) logged across ${subharnessAudit.departments.length} department(s) (blocked: ${subharnessAudit.totals.blocked}, failed: ${subharnessAudit.totals.failed})`
        : `Paper-only / undelivered sub-harness (0 delivered pass tasks since init) for: ${subharnessAudit.paperOnlyDepartments.join(', ')}`,
    });
    if (!delegationPassed) {
      warnings.push(
        `L7_RUNTIME_DELEGATION_EVIDENCE: Paper-only / undelivered sub-harness (0 delivered pass tasks since init) for: ${subharnessAudit.paperOnlyDepartments.join(', ')}`
      );
    }
  }

  // Penalty for hard rules trapped in non-deterministic CLAUDE.md when hooks/deny aren't backing them
  const unbackedTraps = ruleTraps.filter((t) => {
    if (t.id === 'env-read-rule') return !(hasEnvDeny && hasMinDenyRules);
    if (t.id === 'force-push-rule') return !(hasDestructiveDeny && hasMinDenyRules);
    if (t.id === 'always-test-rule') return !hasStopHook;
    if (t.id === 'always-format-rule') return !hasPreOrPostHook;
    return true;
  });

  const hollowInstructionCount = instructionFiles.filter((f) => f.hollow).length;
  const hollowPenalty = Math.min(10, hollowInstructionCount * 5);

  const rawScore = checks.reduce((sum, c) => sum + (c.passed ? c.points : 0), 0);
  const trapPenalty = Math.min(15, unbackedTraps.length * 5);
  const score = Math.max(0, rawScore - trapPenalty - subharnessPenalty - hollowPenalty);

  // Determine highest contiguous maturity level (0-7), ignoring non-blocking warning checks
  let maturityLevel = 0;
  for (let lvl = 1; lvl <= 7; lvl++) {
    const levelChecks = checks.filter((c) => c.level === lvl && c.severity !== 'warning');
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

  let nextAction;
  if (maturityLevel < 4) {
    nextAction =
      'Run `harnesskit quickstart` (or call MCP tool `harness_quickstart_repo`) to set up Level 4 safety walls and verification loop in 60 seconds.';
  } else if (maturityLevel < 6) {
    nextAction =
      'Run `harnesskit upgrade --tier team` (or call MCP tool `harness_upgrade_tier`) to promote to Level 6 with Builder/Reviewer agents and DAG graph.';
  } else if (maturityLevel < 7) {
    nextAction =
      'Run `harnesskit upgrade --tier org` (or call MCP tool `harness_upgrade_tier`) to promote to Level 7 with failure attribution and department sub-harnesses.';
  } else {
    nextAction =
      'Repository is at Level 7. Use `harness_check_convergence`, `harness_log_failure`, and `harness_log_outcome` during runs — and pair with TokenGuard IDE for hard dollar-spend caps on overnight loops.';
  }

  // Honest Configured vs. Verified capability breakdown (static config presence != live execution proof)
  const configured = [];
  const verified = [];
  const unverified = [];

  if (stack.testCommand || stack.lintCommand || stack.typecheckCommand) configured.push('verifiable_commands');
  if (hasDeterministicWalls) configured.push('deterministic_walls');
  if (hasProgressFile) configured.push('session_memory');
  if (!hasPersonalLeak) verified.push('tier1_personal_leak_hygiene');
  if (hasStopHook) {
    configured.push('stop_hook_loop');
    unverified.push('stop_hook_live_execution');
  }
  if (hasCircuitBreaker && hasBudgetGuard) configured.push('convergence_and_budget');
  if (graphExists) configured.push('execution_graph_file');
  if (hasGraph) verified.push('dag_acyclicity_and_schema');
  if (hasEvaluatorAndGates) verified.push('topological_evaluator_and_gate_reachability');
  if (hasFailureLog) {
    configured.push('failure_attribution_ledger');
    if (failureLogRaw && failureLogRaw.trim().length > 0) {
      verified.push('failure_attribution_records');
    } else {
      unverified.push('failure_attribution_records');
    }
  }
  if (subharnessAudit.present) {
    configured.push('multi_department_subharnesses');
    if (subharnessAudit.missingAgents.length === 0) {
      verified.push('native_subagent_definitions');
    }
    if (subharnessAudit.paperOnlyDepartments.length === 0 && subharnessAudit.totalExecutedTasks > 0) {
      verified.push('subharness_delivered_outcomes');
    } else {
      unverified.push('subharness_delivered_outcomes');
    }
  }

  const capabilities = {
    configured,
    verified,
    unverified,
    configuredCount: configured.length,
    verifiedCount: verified.length,
    unverifiedCount: unverified.length,
    note: 'Static audit verifies structure, DAG acyclicity, gate reachability, and recorded delivered outcomes; run `node .harness/verify-loop.mjs --strict` for live command execution proof.',
  };

  return {
    repoDir: absDir,
    stack,
    score,
    maturityLevel,
    maturityLabel: levelNames[maturityLevel],
    capabilities,
    graphValidation: graphValidation
      ? {
          valid: graphValidation.valid,
          nodeCount: graphValidation.nodeCount,
          waveCount: graphValidation.waveCount,
          gateReachability: graphValidation.gateReachability,
          errors: graphValidation.errors,
          warnings: graphValidation.warnings,
        }
      : null,
    checks,
    warnings,
    instructionFiles,
    ruleTraps: unbackedTraps,
    nextAction,
  };
}

export function formatAuditSummary(report) {
  const stackLabel = report.stack.languages.length ? report.stack.languages.join(', ') : 'generic';
  const testInfo = report.stack.testCommand || report.stack.lintCommand || 'no test command detected';
  const cap = report.capabilities || { configuredCount: 0, verifiedCount: 0, unverifiedCount: 0 };
  const lines = [
    `HarnessKit Audit Summary — ${report.maturityLabel} (${report.score}/100)`,
    `Stack: ${stackLabel} (${testInfo}) | Configured: ${cap.configuredCount} | Verified: ${cap.verifiedCount} | Unverified: ${cap.unverifiedCount} | Rule traps: ${report.ruleTraps.length} | Warnings: ${report.warnings.length}`,
    `Next: ${report.nextAction}`,
  ];
  return lines.join('\n') + '\n';
}

export function formatAuditMarkdown(report) {
  const cap = report.capabilities || { configured: [], verified: [], unverified: [], configuredCount: 0, verifiedCount: 0, unverifiedCount: 0, note: '' };
  const lines = [
    `# HarnessKit Core Repo Audit`,
    ``,
    `- **Repository:** \`${report.repoDir}\``,
    `- **Detected Stack:** ${report.stack.languages.length ? report.stack.languages.join(', ') : 'generic'}`,
    `- **Score:** **${report.score} / 100**`,
    `- **Maturity:** **${report.maturityLabel}**`,
    `- **Configured vs. Verified:** ${cap.configuredCount} configured · ${cap.verifiedCount} verified · ${cap.unverifiedCount} awaiting live execution proof`,
    ``,
    `## Configured vs. Verified Capability Summary`,
    `- **Configured (static presence):** ${cap.configured.length ? cap.configured.join(', ') : 'none'}`,
    `- **Verified (structural / graph / delivered evidence):** ${cap.verified.length ? cap.verified.join(', ') : 'none'}`,
    `- **Unverified (requires live run or delivered outcomes):** ${cap.unverified.length ? cap.unverified.join(', ') : 'none'}`,
    `> ${cap.note}`,
    ``,
    `## Layer-by-Layer Checks (Levels 1–7)`,
    `| Layer | Check | Status | Details |`,
    `| :--- | :--- | :--- | :--- |`,
  ];

  for (const c of report.checks) {
    const status = c.passed ? 'PASS' : c.severity === 'warning' ? 'WARN' : 'MISSING';
    lines.push(`| L${c.level} | ${c.name} | ${status} | ${c.detail} |`);
  }

  if (report.warnings.length > 0) {
    lines.push(``, `## Warnings`);
    for (const w of report.warnings) {
      lines.push(`- ${w}`);
    }
  }

  if (report.ruleTraps.length > 0) {
    lines.push(``, `## Non-Deterministic Rule Traps in Instruction Files`);
    lines.push(
      `Anthropic's Claude Code best practices warn that prose in \`CLAUDE.md\` / \`CONTEXT.md\` / \`.agents/rules/*.md\` is a guideline, not a wall. Move these into deterministic hooks/deny rules:`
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
    `> **Overnight Loop Cost Protection:** HarnessKit Core (MIT OSS) provides iteration & oscillation circuit-breakers. For hard dollar-budget caps, secret redaction, and SOC 2 prompt audit logs across Claude/OpenAI/OpenRouter, pair with **TokenGuard IDE** (https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide).`
  );

  return lines.join('\n') + '\n';
}
