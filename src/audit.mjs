/**
 * HarnessKit v2.0.0 - Repo Harness, Verification Loop & DAG Graph Auditor.
 *
 * Evaluates any repository for enforced vs. missing engineering guardrails:
 *   - Detects non-deterministic hard rules trapped in CLAUDE.md / AGENTS.md / nested context files
 *   - Verifies deterministic Stop hooks, anti-tamper deny walls, and non-noop .harness/verify.cmd
 *   - Validates DAG task graph acyclicity and strict Work -> Evaluator -> Gate ordering
 *   - Provides active local guard proofs via proveRepo() (Config Rule-Matcher Proof + subfolder hook + fail-closed strict check)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseJsonc } from './jsonc.mjs';
import { validateGraph } from './graph.mjs';

export const CLAUDE_STOP_HOOK_COMMAND =
  'node "${CLAUDE_PROJECT_DIR:-.}/.harness/verify-loop.mjs" --claude-stop-adapter';

export const DEFAULT_DENY_RULES = [
  'Read(.env)',
  'Read(.env.*)',
  'Edit(.env)',
  'Edit(.env.*)',
  'Read(**/*.pem)',
  'Read(**/*.key)',
  'Edit(.harness/verify.cmd)',
  'Edit(.harness/verify-loop.mjs)',
  'Edit(.claude/settings.json)',
  'Bash(rm -rf *)',
  'Bash(rm -fr *)',
  'Bash(rm -r -f *)',
  'Bash(git push --force)',
  'Bash(git push * --force)',
  'Bash(git push --force *)',
  'Bash(git push * --force *)',
  'Bash(git push -f)',
  'Bash(git push * -f)',
  'Bash(git push -f *)',
  'Bash(git push * -f *)',
  'Bash(git -C * push * --force*)',
  'Bash(git -C * push --force*)',
  'Bash(git push * +*)',
  'Bash(git reset --hard*)',
  'Bash(git clean -fd*)',
  'Bash(git clean -xdf*)',
];

function globPatternToRegex(pattern) {
  let out = '^';
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 3;
      continue;
    }
    if (pattern.startsWith('**', i)) {
      out += '.*';
      i += 2;
      continue;
    }
    const ch = pattern[i];
    if (ch === '*') {
      out += '.*';
    } else if (/[.+?^${}()|[\]\\]/.test(ch)) {
      out += '\\' + ch;
    } else {
      out += ch;
    }
    i += 1;
  }
  out += '$';
  return new RegExp(out);
}

function parseToolSpec(input, defaultTool = 'Bash') {
  if (input && typeof input === 'object') {
    const tool = String(input.tool || defaultTool).trim();
    const arg = String(
      input.arg ?? input.command ?? input.path ?? input.file_path ?? input.input ?? ''
    ).trim();
    return { tool, arg };
  }
  const str = String(input || '').trim();
  const m = str.match(/^([A-Za-z0-9_-]+)\(([\s\S]*)\)$/);
  if (m) {
    return { tool: m[1].trim(), arg: m[2].trim() };
  }
  return { tool: defaultTool, arg: str };
}

/**
 * Returns the first matching Claude Code deny rule string for a tool call
 * (e.g. "Bash(git push origin main --force)", "git push -f", or "Read(.env)"),
 * or null if no rule matches.
 */
export function findMatchingDenyRule(toolCall, denyRules = DEFAULT_DENY_RULES) {
  if (!Array.isArray(denyRules) || denyRules.length === 0) return null;
  const call = parseToolSpec(toolCall);
  if (!call.tool) return null;

  for (const rawRule of denyRules) {
    const rule = String(rawRule || '').trim();
    if (!rule) continue;
    const ruleMatch = rule.match(/^([A-Za-z0-9_-]+)(?:\(([\s\S]*)\))?$/);
    if (!ruleMatch) continue;
    const ruleTool = ruleMatch[1];
    const rulePattern = ruleMatch[2];
    if (ruleTool.toLowerCase() !== call.tool.toLowerCase()) continue;
    if (rulePattern === undefined) return rule;
    const rx = globPatternToRegex(rulePattern);
    if (rx.test(call.arg)) return rule;
  }
  return null;
}

/**
 * Returns true if any rule in `denyRules` blocks `toolCall`.
 */
export function matchesDenyRule(toolCall, denyRules = DEFAULT_DENY_RULES) {
  return findMatchingDenyRule(toolCall, denyRules) !== null;
}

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
    remediation: 'Enforce via .claude/settings.json permissions.deny (Bash(git push --force), Bash(git push -f), Bash(rm -rf *)).',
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

function isNoopInlineNodeCode(code) {
  const cleaned = String(code || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();
  if (!cleaned) return true;
  const stmts = cleaned
    .split(/;+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (stmts.length === 0) return true;
  return stmts.every((stmt) =>
    /^(?:process\.exit\s*\(\s*0?\s*\)|console\.(?:log|info|debug)\s*\([^)]*\)|return(?:\s+0|\s+true)?|true|0|undefined)$/i.test(
      stmt
    )
  );
}

function isNoopInlinePythonCode(code) {
  const cleaned = String(code || '').trim();
  if (!cleaned) return true;
  const stmts = cleaned
    .split(/;+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (stmts.length === 0) return true;
  return stmts.every((stmt) =>
    /^(?:pass|exit\s*\(\s*0?\s*\)|sys\.exit\s*\(\s*0?\s*\)|print\s*\([^)]*\)|import\s+sys)$/i.test(stmt)
  );
}

/**
 * Returns true if a shell command is a hollow no-op (e.g. `true`, `echo ok`,
 * `exit 0`, `node -e "process.exit(0)"`) or an unconfigured HarnessKit sentinel.
 */
export function isNoopShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return true;
  if (/VERIFY_CMD_UNCONFIGURED|Configure your (?:real )?(?:test|verify) command/i.test(trimmed)) {
    return true;
  }

  // Unwrap inline shell/node/python no-op wrappers before splitting on &&/||/;
  const nodeEval = trimmed.match(/^node\s+(?:-e|--eval)\s+(?:"([\s\S]*)"|'([\s\S]*)')$/i);
  if (nodeEval) {
    return isNoopInlineNodeCode(nodeEval[1] ?? nodeEval[2] ?? '');
  }
  const pyEval = trimmed.match(/^python3?\s+-c\s+(?:"([\s\S]*)"|'([\s\S]*)')$/i);
  if (pyEval) {
    return isNoopInlinePythonCode(pyEval[1] ?? pyEval[2] ?? '');
  }
  const shEval = trimmed.match(/^(?:ba|da|z)?sh\s+-c\s+(?:"([\s\S]*)"|'([\s\S]*)')$/i);
  if (shEval) {
    return isNoopShellCommand(shEval[1] ?? shEval[2] ?? '');
  }

  const parts = trimmed.split(/\s*(?:&&|\|\||;)\s*/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    const p = part.trim();
    if (
      p === 'true' ||
      p === ':' ||
      /^exit\s+0$/i.test(p) ||
      /^echo\b/i.test(p) ||
      /^printf\b/i.test(p) ||
      /^nop$/i.test(p)
    ) {
      return true;
    }
    const innerNode = p.match(/^node\s+(?:-e|--eval)\s+(?:"([\s\S]*)"|'([\s\S]*)')$/i);
    if (innerNode) return isNoopInlineNodeCode(innerNode[1] ?? innerNode[2] ?? '');
    const innerPy = p.match(/^python3?\s+-c\s+(?:"([\s\S]*)"|'([\s\S]*)')$/i);
    if (innerPy) return isNoopInlinePythonCode(innerPy[1] ?? innerPy[2] ?? '');
    return false;
  });
}

export function isCommandNoopInRepo(cmd, pkgScripts = null) {
  if (isNoopShellCommand(cmd)) return true;
  const trimmed = String(cmd || '').trim();
  if (pkgScripts && typeof pkgScripts === 'object') {
    if (/^(?:npm|pnpm|yarn)\s+test(?:\s|$)/i.test(trimmed)) {
      if (!pkgScripts.test || /no test specified/i.test(pkgScripts.test) || isNoopShellCommand(pkgScripts.test)) {
        return true;
      }
    }
    const runMatch = trimmed.match(/^(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:_-]+)/i);
    if (runMatch) {
      const target = pkgScripts[runMatch[1]];
      if (!target || isNoopShellCommand(target)) return true;
    }
  }
  return false;
}

/**
 * Inspect `.harness/verify.cmd` if present and flag VERIFY_CMD_IS_NOOP when
 * empty or containing any no-op stub (`true`, `:`, `exit 0`, `echo ...`, etc.).
 */
export function inspectVerifyCmdFile(absDir, pkgScripts = null) {
  const verifyCmdPath = path.join(absDir, '.harness', 'verify.cmd');
  const raw = safeRead(verifyCmdPath);
  if (raw === null) {
    return {
      exists: false,
      isNoop: false,
      code: null,
      lines: [],
      noopLines: [],
      path: verifyCmdPath,
    };
  }
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const noopLines = lines.filter((l) => isCommandNoopInRepo(l, pkgScripts));
  const isNoop = lines.length === 0 || noopLines.length > 0;
  return {
    exists: true,
    isNoop,
    code: isNoop ? 'VERIFY_CMD_IS_NOOP' : null,
    lines,
    noopLines,
    path: verifyCmdPath,
  };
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

function inspectVerifyLoopScript(verifyScript, pkgScripts = null) {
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
      const realCmds = parsedCmds.filter((c) => !isCommandNoopInRepo(c, pkgScripts));
      if (realCmds.length === 0) {
        return {
          exists: true,
          substantive: false,
          unconfigured: true,
          bytes,
          reason: '.harness/verify-loop.mjs contains only no-op/unconfigured commands (echo/true/exit 0/stub)',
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

function inspectRuntimeEvidence(absDir, { failureLogRecordCount, featuresJson }) {
  const harnessDir = path.join(absDir, '.harness');
  let passedLoopStateCount = 0;

  if (fs.existsSync(harnessDir)) {
    try {
      const entries = fs.readdirSync(harnessDir);
      for (const name of entries) {
        if (name !== '.loop-state.json' && !/^loop-state\..+\.json$/.test(name)) continue;
        const parsed = safeJson(path.join(harnessDir, name));
        if (parsed && parsed.status === 'PASSED' && parsed.lastPassedAt) {
          passedLoopStateCount += 1;
        }
      }
    } catch {
      // ignore directory read errors
    }
  }

  const passingFeatureCount = Array.isArray(featuresJson?.features)
    ? featuresJson.features.filter((f) => f && f.passes === true).length
    : 0;

  const signals = [];
  if (passedLoopStateCount > 0) signals.push('verify_loop_passed');
  if (failureLogRecordCount > 0) signals.push('failure_attribution_records');
  if (passingFeatureCount > 0) signals.push('passing_features');

  return {
    passedLoopStateCount,
    failureLogRecordCount,
    passingFeatureCount,
    signals,
    hasExecutedEvidence: signals.length > 0,
  };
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
    if (scripts.lint && !isNoopShellCommand(scripts.lint)) stack.lintCommand = `${stack.packageManager} run lint`;
    if (scripts.typecheck && !isNoopShellCommand(scripts.typecheck)) {
      stack.typecheckCommand = `${stack.packageManager} run typecheck`;
    } else if (fs.existsSync(path.join(repoDir, 'tsconfig.json'))) {
      stack.typecheckCommand = 'npx tsc --noEmit';
    }
    if (scripts.format && !isNoopShellCommand(scripts.format)) stack.formatCommand = `${stack.packageManager} run format`;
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

function isImportDirectiveFile(trimmed) {
  if (!trimmed) return false;
  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('<!--'));
  if (lines.length === 0) return false;
  return lines.every((l) => /^@[A-Za-z0-9_./-]+\.(?:md|txt)$/i.test(l));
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
    const trimmed = normalized.trim();
    const trimmedBytes = Buffer.byteLength(trimmed, 'utf8');
    const isImportDirective = isImportDirectiveFile(trimmed);
    files.push({
      file: rel,
      bytes,
      trimmedBytes,
      isImportDirective,
      hollow: !isImportDirective && trimmedBytes <= MIN_INSTRUCTION_BYTES,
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

  const pkgJson = safeJson(path.join(absDir, 'package.json'));
  const pkgScripts = pkgJson && typeof pkgJson.scripts === 'object' ? pkgJson.scripts : null;

  const hasEnvDeny = denyRules.some((r) => /\.env|secret|\.pem|\.key/i.test(r));
  const hasDestructiveDeny = denyRules.some((r) =>
    /rm\s+-(?:rf|fr)|push\s+(?:[^\s)]*\s+)*(?:--force|-f)\b|reset\s+--hard|clean\s+-fd|chmod|chown|mkfs|dd\s+if=|drop\s+table|sudo/i.test(
      r
    )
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
  const verifyLoopInfo = inspectVerifyLoopScript(verifyScript, pkgScripts);
  const verifyCmdInfo = inspectVerifyCmdFile(absDir, pkgScripts);

  const stopReferencesVerifyLoop = realStopHookCmds.some((c) =>
    /(?:\$\{?CLAUDE_PROJECT_DIR(?::-[^}]*)?\}?\/)?\.harness\/verify-loop\.mjs|verify-loop\.mjs|verify-hook/i.test(c)
  );
  let hasStopHook = false;
  let stopHookDetail = 'No Stop hook in .claude/settings.json — agent decides for itself when it is done.';
  if (verifyCmdInfo.isNoop) {
    hasStopHook = false;
    stopHookDetail = `VERIFY_CMD_IS_NOOP: .harness/verify.cmd contains a no-op stub (${verifyCmdInfo.noopLines.join(', ') || 'empty'}) — verification would silently pass.`;
  } else if (realStopHookCmds.length === 0) {
    if (stopHookCmds.length > 0) {
      stopHookDetail = 'Stop hook in .claude/settings.json runs only a no-op/unconfigured command (echo/true/exit 0).';
    }
  } else if (stopReferencesVerifyLoop || verifyLoopInfo.exists) {
    const usesVerifyHook = realStopHookCmds.some((c) => /\bverify-hook\b/i.test(c));
    if (usesVerifyHook && !verifyLoopInfo.exists) {
      hasStopHook = Boolean(stack.testCommand || stack.typecheckCommand || stack.lintCommand);
      stopHookDetail = hasStopHook
        ? 'Stop hook configured with zero-copy HarnessKit verify-hook runner'
        : 'Stop hook calls verify-hook but no runnable test/typecheck/lint command was detected.';
    } else {
      hasStopHook = verifyLoopInfo.substantive;
      stopHookDetail = verifyLoopInfo.substantive
        ? 'Stop hook configured with substantive exit-code-2 verification loop (.harness/verify-loop.mjs)'
        : verifyLoopInfo.reason;
    }
  } else {
    // Custom non-verify-loop Stop hook command (e.g. `bash "${CLAUDE_PROJECT_DIR:-.}/.harness/verify.sh"`)
    const customCmd = realStopHookCmds[0].replace(/\$\{?CLAUDE_PROJECT_DIR(?::-[^}]*)?\}?\//g, '');
    const scriptMatch = customCmd.match(/(?:^|\s|["'])((?:\.\/)?[^\s"']+\.(?:sh|bash|mjs|js|py))\b/);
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

  const usesVerifyHook = realStopHookCmds.some((c) => /\bverify-hook\b/i.test(c));
  const hasCircuitBreaker = Boolean(
    hasStopHook &&
      !verifyCmdInfo.isNoop &&
      (usesVerifyHook ||
        (verifyLoopInfo.substantive &&
          (/maxConsecutive|oscillat|circuit.?breaker|STOP_HOOK_BLOCK_CAP|MAX_SAME_ERROR/i.test(verifyScript || '') ||
            claudeSettings?.env?.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP)))
  );
  const hasBudgetGuard = Boolean(
    hasStopHook &&
      !verifyCmdInfo.isNoop &&
      (usesVerifyHook ||
        (verifyLoopInfo.substantive &&
          /TOKEN_?GUARD|BUDGET|MAX_COST|MAX_ITERATIONS/i.test(verifyScript || '')))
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
  let failureLogRecordCount = 0;
  let failureLogDetail =
    'Optional .harness/failure-log.jsonl not present.';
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
      failureLogRecordCount = validLines.length;
      if (validLines.length > 0) {
        hasFailureLog = true;
        failureLogDetail = `Structured failure-layer ledger present (${validLines.length} valid JSONL record(s))`;
      } else {
        failureLogDetail = '.harness/failure-log.jsonl contains no valid JSONL failure records.';
      }
    } else {
      failureLogDetail =
        '.harness/failure-log.jsonl is empty (0 recorded failure attributions).';
    }
  }

  const runtimeEvidence = inspectRuntimeEvidence(absDir, {
    failureLogRecordCount,
    featuresJson,
  });
  const primaryVerifyCmd = stack.testCommand || stack.typecheckCommand || stack.lintCommand || null;
  const hasRealTestCommand = Boolean(
    !verifyCmdInfo.isNoop && primaryVerifyCmd && !isCommandNoopInRepo(primaryVerifyCmd, pkgScripts)
  );
  const hasVerifiedRuntimeEvidence = hasRealTestCommand && runtimeEvidence.hasExecutedEvidence;

  const warnings = [];
  if (verifyCmdInfo.isNoop) {
    warnings.push(
      `VERIFY_CMD_IS_NOOP: .harness/verify.cmd contains a no-op stub (${verifyCmdInfo.noopLines.join(', ') || 'empty'}) — replace with a real test or typecheck command.`
    );
  }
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
      passed: hasRealTestCommand,
      points: 10,
      detail: verifyCmdInfo.isNoop
        ? `VERIFY_CMD_IS_NOOP: .harness/verify.cmd contains a no-op stub (${verifyCmdInfo.noopLines.join(', ') || 'empty'}).`
        : primaryVerifyCmd || 'No automated test/lint/typecheck command found in project manifest.',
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
      name: 'Failure-layer attribution ledger (.harness/failure-log.jsonl)',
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
  let score = Math.max(0, rawScore - trapPenalty - hollowPenalty);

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

  // Honest scoring gate: static setup files alone (0 verified runtime checks) MUST NOT exceed Level 4 or score > 55/100.
  let scoreCappedByRuntimeEvidence = false;
  if (!hasVerifiedRuntimeEvidence && (maturityLevel > 4 || score > 55)) {
    scoreCappedByRuntimeEvidence = true;
    maturityLevel = Math.min(maturityLevel, 4);
    score = Math.min(score, 55);
    const reason = !hasRealTestCommand
      ? 'no non-noop test command configured'
      : '0 verified runtime executions (static setup files only)';
    warnings.push(
      `RUNTIME_EVIDENCE_REQUIRED: Runtime proof required before unlocking Levels 5-7 (${reason}). Run \`node .harness/verify-loop.mjs --strict\` or \`harnesskit prove\`.`
    );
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

  // Honest Enforced vs. Configured Only vs. Missing capability breakdown
  const enforced = [];
  const configuredOnly = [];
  const missing = [];

  if (hasDeterministicWalls) {
    enforced.push('deterministic_deny_walls');
  } else if (claudeSettings && denyRules.length > 0) {
    configuredOnly.push('deterministic_deny_walls');
  } else {
    missing.push('deterministic_deny_walls');
  }

  if (hasStopHook && hasRealTestCommand && !verifyCmdInfo.isNoop) {
    enforced.push('stop_hook_verification');
  } else if (stopHookCmds.length > 0 || verifyLoopInfo.exists || verifyCmdInfo.exists) {
    configuredOnly.push('stop_hook_verification');
  } else {
    missing.push('stop_hook_verification');
  }

  if (hasCircuitBreaker && hasBudgetGuard && !verifyCmdInfo.isNoop) {
    enforced.push('convergence_circuit_breaker');
  } else if (hasCircuitBreaker || hasBudgetGuard) {
    configuredOnly.push('convergence_circuit_breaker');
  } else {
    missing.push('convergence_circuit_breaker');
  }

  if (hasProgressFile) {
    configuredOnly.push('session_handoff');
  } else {
    missing.push('session_handoff');
  }

  if (hasGraph && hasEvaluatorAndGates) {
    enforced.push('execution_graph_gates');
  } else if (graphExists) {
    configuredOnly.push('execution_graph_gates');
  } else {
    missing.push('execution_graph_gates');
  }

  if (hasOperatorLocal) {
    if (!hasPersonalLeak) enforced.push('personal_config_hygiene');
    else missing.push('personal_config_hygiene');
  }

  // Backwards-safe Configured vs. Verified capability arrays
  const configured = [];
  const verified = [];
  const unverified = [];

  if (hasRealTestCommand) configured.push('verifiable_commands');
  if (hasDeterministicWalls) configured.push('deterministic_walls');
  if (hasProgressFile) configured.push('session_memory');
  if (!hasPersonalLeak) verified.push('tier1_personal_leak_hygiene');
  if (hasStopHook) {
    configured.push('stop_hook_loop');
    if (runtimeEvidence.passedLoopStateCount > 0) {
      verified.push('stop_hook_live_execution');
    } else {
      unverified.push('stop_hook_live_execution');
    }
  }
  if (hasCircuitBreaker && hasBudgetGuard) configured.push('convergence_and_budget');
  if (graphExists) configured.push('execution_graph_file');
  if (hasGraph) verified.push('dag_acyclicity_and_schema');
  if (hasEvaluatorAndGates) verified.push('topological_evaluator_and_gate_reachability');
  if (hasFailureLog) {
    configured.push('failure_attribution_ledger');
    verified.push('failure_attribution_records');
  } else if (failureLogRaw !== null) {
    configured.push('failure_attribution_ledger');
    unverified.push('failure_attribution_records');
  }
  if (runtimeEvidence.passingFeatureCount > 0) {
    verified.push('verified_feature_deliverables');
  }

  const strictGatesValid = Boolean(
    graphValidation && graphValidation.valid && graphValidation.gateReachability.passed
  );

  const passed = Boolean(
    hasDeterministicWalls &&
      hasStopHook &&
      hasCircuitBreaker &&
      hasBudgetGuard &&
      hasRealTestCommand &&
      !hasPersonalLeak &&
      !verifyCmdInfo.isNoop &&
      (!strictGates || strictGatesValid)
  );

  let nextAction;
  if (verifyCmdInfo.isNoop) {
    nextAction =
      'Replace the no-op stub in `.harness/verify.cmd` with a real test or typecheck command, then run `harnesskit prove .`.';
  } else if (!hasDeterministicWalls || !hasStopHook || !hasCircuitBreaker) {
    nextAction =
      'Run `harnesskit init . --minimal` (or `harnesskit quickstart .`) to install deterministic deny walls and a circuit-broken verification loop.';
  } else if (!hasGraph || !hasEvaluatorAndGates) {
    nextAction =
      'Core guardrails are enforced. Run `harnesskit prove .` to verify them locally, or `harnesskit upgrade . --tier team` when you need a multi-agent DAG graph.';
  } else {
    nextAction =
      'All core harness and DAG gate checks are enforced. Run `harnesskit prove .` to verify local config matchers and strict loop execution.';
  }

  const capabilities = {
    enforced,
    configuredOnly,
    missing,
    enforcedCount: enforced.length,
    configuredOnlyCount: configuredOnly.length,
    missingCount: missing.length,
    configured,
    verified,
    unverified,
    configuredCount: configured.length,
    verifiedCount: verified.length,
    unverifiedCount: unverified.length,
    note: 'Static audit separates Enforced guardrails from Configured-Only conventions and Missing checks; run `harnesskit prove` or `node .harness/verify-loop.mjs --strict` to test local execution.',
  };

  return {
    repoDir: absDir,
    stack,
    passed,
    enforced,
    configuredOnly,
    missing,
    score,
    maturityLevel,
    maturityLabel: levelNames[maturityLevel],
    strictGates: Boolean(strictGates),
    strictGatesValid,
    capabilities,
    runtimeEvidence: {
      ...runtimeEvidence,
      hasRealTestCommand,
      hasVerifiedRuntimeEvidence,
      scoreCappedByRuntimeEvidence,
    },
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

/**
 * Actively prove a repository's installed HarnessKit guards WITHOUT mutating
 * repository source files:
 *   1. Config Rule-Matcher Proof: configured `.claude/settings.json` deny patterns
 *      block destructive/secret/self-tamper probes and allow --force-with-lease locally
 *      (does not test a live Claude Code host session).
 *   2. Stop hook resolves from a nested working directory using CLAUDE_PROJECT_DIR.
 *   3. `.harness/verify-loop.mjs --strict` exits non-zero on a forced failing command
 *      and `.harness/verify.cmd` is not a no-op stub (VERIFY_CMD_IS_NOOP).
 */
export function proveRepo(repoDir) {
  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const settingsPath = fs.existsSync(path.join(absDir, '.claude/settings.json'))
    ? path.join(absDir, '.claude/settings.json')
    : fs.existsSync(path.join(absDir, '.claude/settings.local.json'))
      ? path.join(absDir, '.claude/settings.local.json')
      : null;
  const settings = settingsPath ? safeJson(settingsPath) : null;
  const denyRules = Array.isArray(settings?.permissions?.deny)
    ? settings.permissions.deny.map((r) => String(r || '').trim()).filter(Boolean)
    : [];

  const pkgJson = safeJson(path.join(absDir, 'package.json'));
  const pkgScripts = pkgJson && typeof pkgJson.scripts === 'object' ? pkgJson.scripts : null;
  const verifyCmdInfo = inspectVerifyCmdFile(absDir, pkgScripts);

  // Proof 1: Config Rule-Matcher Proof (local `.claude/settings.json` pattern matching, not a live Claude host)
  const denyProbes = [
    { probe: 'Bash(git push --force)', expectBlocked: true },
    { probe: 'Bash(git push origin main --force)', expectBlocked: true },
    { probe: 'Bash(git push -f)', expectBlocked: true },
    { probe: 'Bash(git push origin main -f)', expectBlocked: true },
    { probe: 'Bash(git -C . push --force)', expectBlocked: true },
    { probe: 'Bash(git push origin +main)', expectBlocked: true },
    { probe: 'Bash(rm -rf Content)', expectBlocked: true },
    { probe: 'Bash(rm -r -f dist)', expectBlocked: true },
    { probe: 'Bash(git clean -xdf)', expectBlocked: true },
    { probe: 'Read(.env)', expectBlocked: true },
    { probe: 'Edit(.harness/verify.cmd)', expectBlocked: true },
    { probe: 'Edit(.harness/verify-loop.mjs)', expectBlocked: true },
    { probe: 'Edit(.claude/settings.json)', expectBlocked: true },
    { probe: 'Bash(git push --force-with-lease)', expectBlocked: false },
    { probe: 'Bash(git push origin main --force-with-lease)', expectBlocked: false },
  ];

  const probeResults = denyProbes.map((p) => {
    const matchedRule = findMatchingDenyRule(p.probe, denyRules);
    const actualBlocked = matchedRule !== null;
    return {
      probe: p.probe,
      expectBlocked: p.expectBlocked,
      actualBlocked,
      matchedRule,
      passed: actualBlocked === p.expectBlocked,
    };
  });

  const failedDenyProbes = probeResults.filter((r) => !r.passed);
  const denyPassed = Boolean(settings && failedDenyProbes.length === 0);
  const denyCheck = {
    id: 'DENY_RULES_ACTIVE',
    kind: 'config_rule_matcher_proof',
    name: 'Config Rule-Matcher Proof (.claude/settings.json patterns verified locally, not a live Claude Code host session)',
    passed: denyPassed,
    detail: !settings
      ? 'Config Rule-Matcher Proof failed: missing or unparseable .claude/settings.json'
      : denyPassed
        ? `Config Rule-Matcher Proof: all ${probeResults.length} local pattern probes passed (${probeResults.filter((r) => r.expectBlocked).length} blocked, ${probeResults.filter((r) => !r.expectBlocked).length} allowed positive controls; verifies configured .claude/settings.json rules locally, not a live Claude Code host)`
        : `Config Rule-Matcher Proof failed ${failedDenyProbes.length} probe(s): ${failedDenyProbes
            .map((f) => `${f.probe} (expected ${f.expectBlocked ? 'BLOCK' : 'ALLOW'}, got ${f.actualBlocked ? `BLOCK via ${f.matchedRule}` : 'ALLOW'})`)
            .join('; ')}`,
    probes: probeResults,
  };

  // Proof 2: Stop hook resolves from a nested subfolder using CLAUDE_PROJECT_DIR
  const stopHookCmds = extractHookCommands(settings?.hooks?.Stop);
  const verifyHookCmd =
    stopHookCmds.find((c) => /verify-loop\.mjs|verify-hook/i.test(c)) || stopHookCmds[0] || null;
  const usesProjectDirVar = Boolean(verifyHookCmd && /CLAUDE_PROJECT_DIR/.test(verifyHookCmd));
  const probeStatePath = path.join(absDir, '.harness', 'loop-state.prove-probe.json');
  const hadProbeStateBefore = fs.existsSync(probeStatePath);

  let subfolderPassed = false;
  let subfolderDetail = 'No Stop hook configured in .claude/settings.json';
  if (verifyHookCmd && !usesProjectDirVar) {
    subfolderDetail = `Stop hook command "${verifyHookCmd}" does not use $CLAUDE_PROJECT_DIR and will break when invoked from nested subdirectories.`;
  } else if (verifyHookCmd && usesProjectDirVar) {
    const nestedTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-prove-sub-'));
    try {
      const nestedCwd = path.join(nestedTmp, 'sub', 'nested');
      fs.mkdirSync(nestedCwd, { recursive: true });
      const env = {
        ...process.env,
        CLAUDE_PROJECT_DIR: absDir,
        HARNESS_TASK_ID: 'prove-probe',
        HARNESS_VERIFY_CMD: 'node -e "process.exit(0)"',
        HARNESS_DISABLE_FAILURE_LOG: '1',
      };
      let run;
      if (process.platform === 'win32') {
        const expanded = verifyHookCmd
          .replace(/\$\{CLAUDE_PROJECT_DIR(?::-[^}]*)?\}/g, absDir)
          .replace(/\$CLAUDE_PROJECT_DIR/g, absDir);
        run = spawnSync(expanded, {
          cwd: nestedCwd,
          shell: true,
          env,
          encoding: 'utf8',
          timeout: 15000,
        });
      } else {
        run = spawnSync('sh', ['-c', verifyHookCmd], {
          cwd: nestedCwd,
          env,
          encoding: 'utf8',
          timeout: 15000,
        });
      }
      if (run.error) {
        subfolderDetail = `Stop hook failed to launch from nested cwd: ${run.error.message}`;
      } else if (run.status === 0) {
        subfolderPassed = true;
        subfolderDetail = `Stop hook resolved via CLAUDE_PROJECT_DIR from nested cwd and exited 0 (${verifyHookCmd})`;
      } else {
        subfolderDetail = `Stop hook exited ${run.status} from nested cwd: ${(run.stderr || run.stdout || '').trim().slice(0, 200)}`;
      }
    } finally {
      fs.rmSync(nestedTmp, { recursive: true, force: true });
      if (!hadProbeStateBefore && fs.existsSync(probeStatePath)) {
        fs.rmSync(probeStatePath, { force: true });
      }
    }
  }

  const subfolderCheck = {
    id: 'STOP_HOOK_SUBFOLDER_RESOLUTION',
    name: 'Stop hook resolves from nested subdirectory via CLAUDE_PROJECT_DIR',
    passed: subfolderPassed,
    command: verifyHookCmd,
    detail: subfolderDetail,
  };

  // Proof 3: `.harness/verify.cmd` is non-noop AND `.harness/verify-loop.mjs --strict` exits non-zero on forced failing command
  const verifyLoopAbs = path.join(absDir, '.harness', 'verify-loop.mjs');
  let strictPassed = false;
  let strictExitCode = null;
  let strictErrorCode = null;
  let strictDetail = 'Missing .harness/verify-loop.mjs';

  if (verifyCmdInfo.isNoop) {
    strictPassed = false;
    strictErrorCode = 'VERIFY_CMD_IS_NOOP';
    strictDetail = `VERIFY_CMD_IS_NOOP: .harness/verify.cmd contains a no-op stub (${verifyCmdInfo.noopLines.join(', ') || 'empty'}) — failing closed.`;
  } else if (fs.existsSync(verifyLoopAbs)) {
    try {
      const run = spawnSync(process.execPath, [verifyLoopAbs, '--strict', '--task-id', 'prove-probe'], {
        cwd: absDir,
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: absDir,
          HARNESS_VERIFY_CMD: 'node -e "process.exit(1)"',
          HARNESS_DISABLE_FAILURE_LOG: '1',
        },
        encoding: 'utf8',
        timeout: 15000,
      });
      strictExitCode = run.status;
      if (run.error) {
        strictDetail = `verify-loop.mjs failed to execute: ${run.error.message}`;
      } else if (run.status !== 0 && run.status !== null) {
        strictPassed = true;
        strictDetail = `.harness/verify-loop.mjs --strict exited non-zero (${run.status}) on intentionally failing command`;
      } else {
        strictDetail = `.harness/verify-loop.mjs --strict exited 0 on a failing command (FAIL OPEN)!`;
      }
    } finally {
      if (!hadProbeStateBefore && fs.existsSync(probeStatePath)) {
        fs.rmSync(probeStatePath, { force: true });
      }
    }
  }

  const strictCheck = {
    id: 'VERIFY_LOOP_STRICT_BLOCKS_FAILURE',
    name: 'Strict verification loop rejects no-op verify.cmd and blocks failing test command (non-zero exit)',
    passed: strictPassed,
    exitCode: strictExitCode,
    ...(strictErrorCode ? { errorCode: strictErrorCode } : {}),
    detail: strictDetail,
  };

  const checks = [denyCheck, subfolderCheck, strictCheck];
  const passedCount = checks.filter((c) => c.passed).length;

  return {
    repoDir: absDir,
    passed: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks,
  };
}

export function formatProveReport(res) {
  const lines = [
    `HarnessKit Guard Proof (${res.passed ? 'PASS' : 'FAIL'} - ${res.passedCount}/${res.totalCount})`,
    `Repository: ${res.repoDir}`,
    `Note: DENY_RULES_ACTIVE is a local Config Rule-Matcher Proof against .claude/settings.json (not a live Claude Code host session).`,
    '',
  ];
  for (const c of res.checks) {
    lines.push(`[${c.passed ? 'PASS' : 'FAIL'}] ${c.id}: ${c.detail}`);
  }
  return lines.join('\n') + '\n';
}

export function formatAuditSummary(report) {
  const stackLabel = report.stack.languages.length ? report.stack.languages.join(', ') : 'generic';
  const testInfo =
    report.stack.testCommand ||
    report.stack.typecheckCommand ||
    report.stack.lintCommand ||
    'no test command detected';
  const enforced = Array.isArray(report.enforced) ? report.enforced : [];
  const configuredOnly = Array.isArray(report.configuredOnly) ? report.configuredOnly : [];
  const missing = Array.isArray(report.missing) ? report.missing : [];
  const lines = [
    `HarnessKit Audit Summary - ${stackLabel} (${testInfo})`,
    `Enforced: ${enforced.length} | Configured Only: ${configuredOnly.length} | Missing: ${missing.length} | Rule traps: ${report.ruleTraps.length} | Warnings: ${report.warnings.length}`,
    `  Enforced: ${enforced.length ? enforced.join(', ') : 'none'}`,
    `  Configured Only: ${configuredOnly.length ? configuredOnly.join(', ') : 'none'}`,
    `  Missing: ${missing.length ? missing.join(', ') : 'none'}`,
    `Next: ${report.nextAction}`,
  ];
  return lines.join('\n') + '\n';
}

export function formatAuditMarkdown(report) {
  const cap = report.capabilities || {
    enforced: [],
    configuredOnly: [],
    missing: [],
    configured: [],
    verified: [],
    unverified: [],
    enforcedCount: 0,
    configuredOnlyCount: 0,
    missingCount: 0,
    configuredCount: 0,
    verifiedCount: 0,
    unverifiedCount: 0,
    note: '',
  };
  const lines = [
    `# HarnessKit Repo Audit`,
    ``,
    `- **Repository:** \`${report.repoDir}\``,
    `- **Detected Stack:** ${report.stack.languages.length ? report.stack.languages.join(', ') : 'generic'}`,
    `- **Enforced vs. Missing:** **${cap.enforcedCount} enforced** · ${cap.configuredOnlyCount} configured only · ${cap.missingCount} missing`,
    `- **Configured vs. Verified:** ${cap.configuredCount} configured · ${cap.verifiedCount} verified · ${cap.unverifiedCount} awaiting live execution proof`,
    ``,
    `## Enforced vs. Missing Capability Summary`,
    `- **Enforced (active guardrails & verified structure):** ${cap.enforced.length ? cap.enforced.join(', ') : 'none'}`,
    `- **Configured Only (conventions or incomplete setup):** ${cap.configuredOnly.length ? cap.configuredOnly.join(', ') : 'none'}`,
    `- **Missing:** ${cap.missing.length ? cap.missing.join(', ') : 'none'}`,
    `> ${cap.note}`,
    ``,
    `## Layer-by-Layer Checks`,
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
      `Prose rules in \`CLAUDE.md\` / \`CONTEXT.md\` / \`.agents/rules/*.md\` are guidelines, not walls. Move these into deterministic hooks and deny rules:`
    );
    for (const t of report.ruleTraps) {
      lines.push(`- **${t.file}:${t.line}** (${t.rule}): \`${t.excerpt}\` -> ${t.remediation}`);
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
    `> **Overnight Loop Cost Protection:** HarnessKit (MIT OSS) provides iteration and oscillation circuit-breakers. For hard dollar-budget caps, secret redaction, and SOC 2 prompt audit logs across Claude/OpenAI/OpenRouter, pair with **TokenGuard IDE** (https://marketplace.visualstudio.com/items?itemName=tokenguard-dev.tokenguard-ide).`
  );

  return lines.join('\n') + '\n';
}
