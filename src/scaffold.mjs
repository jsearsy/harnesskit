/**
 * HarnessKit v2.0.1 — Stack-Aware Progressive Repo Harness, Loop & Graph Scaffolder.
 *
 * Supports progressive disclosure:
 *   - Minimal (`init --minimal`):
 *       .claude/settings.json + .harness/verify-loop.mjs
 *   - Starter (`quickstart` / `init --tier starter`):
 *       .claude/settings.json, .harness/verify-loop.mjs, .harness/progress.md,
 *       .harness/operator.local.json.example, .gitignore entry for .harness/operator.local.json
 *   - Team (`upgrade --tier team`):
 *       Adds .harness/features.json, .harness/init.sh, .harness/graph.json,
 *       .claude/agents/builder.md, and read-only .claude/agents/reviewer.md
 */

import { runWindowsCommand } from './windows-command.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLAUDE_STOP_HOOK_COMMAND,
  DEFAULT_DENY_RULES,
  auditRepo,
  detectRepoStack,
  findMatchingDenyRule,
  matchesDenyRule,
} from './audit.mjs';
import {
  appendJsoncArrayItems,
  parseJsonc,
  setJsoncObjectProperty,
  stripJsonComments,
} from './jsonc.mjs';

export {
  CLAUDE_STOP_HOOK_COMMAND,
  DEFAULT_DENY_RULES,
  findMatchingDenyRule,
  matchesDenyRule,
  parseJsonc,
  stripJsonComments,
};
export const VALID_TIERS = ['starter', 'team'];

function resolvePrimaryVerifyCommand(stack) {
  return stack?.testCommand || stack?.typecheckCommand || stack?.lintCommand || null;
}

const OPERATOR_LOCAL_EXAMPLE = {
  schemaVersion: '1.0.0',
  interactionStyle: 'interactive',
  confirmBeforeDestructive: true,
  preferredQuestionFormat: 'multiple-choice',
  defaultNotificationChannel: 'terminal',
};

const UNCONFIGURED_VERIFY_SENTINEL =
  'echo "HarnessKit [VERIFY_CMD_UNCONFIGURED]: configure your real verify command in .harness/verify-loop.mjs" >&2; exit 2';

function buildVerifyLoopScript(stack) {
  // Prioritize primary test command first; never blindly prepend `cargo clippy -- -D warnings`
  // ahead of custom project checks. Users can always override via .harness/verify.cmd or HARNESS_VERIFY_CMD.
  const cmds = [stack.testCommand, stack.typecheckCommand, stack.lintCommand]
    .filter((c) => Boolean(c) && !/cargo\s+clippy\s+--\s+-D\s+warnings/i.test(c));
  const unconfigured = cmds.length === 0;
  const cmdListJson = JSON.stringify(unconfigured ? [UNCONFIGURED_VERIFY_SENTINEL] : cmds);

  return `#!/usr/bin/env node
/**
 * HarnessKit v2.0.1 — Strict CI Verifier & Thin Claude Stop-Hook Adapter
 * with Full-Tail Volatile Output Normalization, Session-Scoped & Per-Task State,
 * 32 MB Buffer, Distinct Timeout Reporting, and Tree-Hash-Bound Circuit-Breaker.
 *
 * Modes:
 *   - Default / --strict (CI, pre-push, CLI):
 *       ALWAYS exits non-zero (exit 2 on failure/unconfigured, exit 1 on breaker trip or timeout).
 *       NEVER tricks CI runners with exit 0 on a failed test!
 *   - --claude-stop-adapter (wired into .claude/settings.json -> hooks.Stop):
 *       Resolves repo root via CLAUDE_PROJECT_DIR (safe from nested subdirectories),
 *       reads hook JSON from stdin (stop_hook_active), persists per-task state
 *       (.harness/loop-state.<taskId>.json), emits structured { continue: true, systemMessage }
 *       JSON on stdout when tripped, and STAYS RELEASED while treeHash === releasedTreeHash
 *       until repo files change or --reset-breaker is run.
 *
 * Custom Verification Override:
 *   - Set HARNESS_VERIFY_CMD="<your command>" in the environment, OR
 *   - Create .harness/verify.cmd with one verification command per line (lines starting with # ignored).
 *   - Set HARNESS_VERIFY_TIMEOUT_MS="<ms>" to override the 300000 ms (5 min) timeout.
 *   - Pass --reset-breaker [--task-id <id>] to clear a tripped breaker state.
 */

import { exec, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMANDS = ${cmdListJson};
const VERIFY_CMD_UNCONFIGURED = ${unconfigured ? 'true' : 'false'};
const MAX_ITERATIONS = Number(process.env.HARNESS_MAX_ITERATIONS || 8);
const MAX_SAME_ERROR = Number(process.env.HARNESS_MAX_SAME_ERROR || 3);
const CMD_TIMEOUT_MS = Number(process.env.HARNESS_VERIFY_TIMEOUT_MS || 300000);
const MAX_BUFFER_BYTES = Number(process.env.HARNESS_VERIFY_MAX_BUFFER || 32 * 1024 * 1024);
const HASH_TAIL_BYTES = 65536;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.CLAUDE_PROJECT_DIR
  ? path.resolve(process.env.CLAUDE_PROJECT_DIR)
  : path.resolve(SCRIPT_DIR, '..');
const HARNESS_DIR = path.join(REPO_ROOT, '.harness');
const VERIFY_CMD_FILE = path.join(HARNESS_DIR, 'verify.cmd');
const FAILURE_LOG_PATH = path.join(HARNESS_DIR, 'failure-log.jsonl');
const ARGS = process.argv.slice(2);
const FORCE_LOG_FAILURE = ARGS.includes('--log-failure');
const RESET_BREAKER = ARGS.includes('--reset-breaker');
const EXPLICIT_STRICT = ARGS.includes('--strict');
const CLAUDE_STOP_ADAPTER = ARGS.includes('--claude-stop-adapter') && !EXPLICIT_STRICT;
const TREE_IGNORE_DIRS = new Set(['.git', '.harness', 'node_modules', 'dist', 'build', '.next', 'target', '.godot']);

function readFlagValue(flag) {
  const eq = flag + '=';
  for (let i = 0; i < ARGS.length; i++) {
    if (ARGS[i] === flag && i + 1 < ARGS.length) return ARGS[i + 1];
    if (ARGS[i].startsWith(eq)) return ARGS[i].slice(eq.length);
  }
  return null;
}

function sanitizeTaskId(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function detectWorktreeTaskId() {
  try {
    const dotGit = path.join(REPO_ROOT, '.git');
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8').trim();
      const m = content.match(/gitdir:\\s*(.+)$/im);
      if (m) {
        const base = path.basename(m[1].trim());
        const safe = sanitizeTaskId(base);
        if (safe) return 'wt-' + safe;
      }
    }
  } catch {
    // ignore worktree probe errors
  }
  return '';
}

function hashSessionId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 10);
}

function resolveStatePath(taskId, sessionId) {
  const sessHash = hashSessionId(sessionId);
  if (taskId && sessHash) {
    return path.join(HARNESS_DIR, \`loop-state.\${taskId}.s-\${sessHash}.json\`);
  }
  if (sessHash) {
    return path.join(HARNESS_DIR, \`loop-state.s-\${sessHash}.json\`);
  }
  return taskId
    ? path.join(HARNESS_DIR, \`loop-state.\${taskId}.json\`)
    : path.join(HARNESS_DIR, '.loop-state.json');
}

const RAW_TASK_ID = readFlagValue('--task-id') || process.env.HARNESS_TASK_ID || detectWorktreeTaskId();
const TASK_ID = sanitizeTaskId(RAW_TASK_ID);
let SESSION_ID = String(readFlagValue('--session-id') || process.env.HARNESS_SESSION_ID || '').trim();
let STATE_PATH = resolveStatePath(TASK_ID, SESSION_ID);

async function readHookStdin() {
  if (!CLAUDE_STOP_ADAPTER || process.stdin.isTTY) return {};
  return await new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners();
      try {
        process.stdin.pause();
      } catch {
        // ignore pause errors
      }
      const trimmed = buf.trim();
      if (!trimmed) return resolve({});
      try {
        const parsed = JSON.parse(trimmed);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    };
    const timer = setTimeout(finish, 100);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 65536) finish();
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

function emitStopAdapterRelease(systemMessage) {
  process.stdout.write(JSON.stringify({ continue: true, systemMessage }) + '\\n');
}

function isNoopVerifyCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return true;
  if (/VERIFY_CMD_UNCONFIGURED|Configure your (?:real )?(?:test|verify) command/i.test(trimmed)) {
    return true;
  }
  const parts = trimmed.split(/\\s*(?:&&|\\|\\||;)\\s*/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    const p = part.trim();
    return p === 'true' || p === ':' || /^exit\\s+0$/i.test(p) || /^echo\\b/i.test(p) || /^printf\\b/i.test(p) || /^nop$/i.test(p);
  });
}

function resolveRuntimeCommands() {
  const envCmd = String(process.env.HARNESS_VERIFY_CMD || '').trim();
  if (envCmd) {
    return { commands: [envCmd], unconfigured: false, noop: false, source: 'HARNESS_VERIFY_CMD' };
  }
  if (fs.existsSync(VERIFY_CMD_FILE)) {
    try {
      const lines = fs
        .readFileSync(VERIFY_CMD_FILE, 'utf8')
        .split(/\\r?\\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      const noopLines = lines.filter((l) => isNoopVerifyCommand(l));
      if (lines.length === 0 || noopLines.length > 0) {
        return {
          commands: [],
          unconfigured: false,
          noop: true,
          noopLines,
          source: '.harness/verify.cmd',
        };
      }
      return { commands: lines, unconfigured: false, noop: false, source: '.harness/verify.cmd' };
    } catch {
      // fall back to static COMMANDS
    }
  }
  return { commands: COMMANDS, unconfigured: VERIFY_CMD_UNCONFIGURED, noop: false, source: 'scaffold' };
}

function emptyState(extra = {}) {
  return {
    status: 'IDLE',
    exitReason: null,
    fingerprint: null,
    treeHash: null,
    releasedTreeHash: null,
    taskId: TASK_ID || null,
    sessionId: SESSION_ID || null,
    iterations: [],
    tripped: false,
    trippedReason: null,
    trippedAt: null,
    trippedFingerprint: null,
    trippedSignature: null,
    trippedTreeHash: null,
    escalationEmitted: false,
    ...extra,
  };
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return {
      ...emptyState(),
      ...(s && typeof s === 'object' ? s : {}),
      iterations: Array.isArray(s?.iterations) ? s.iterations : [],
    };
  } catch {
    return emptyState();
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\\n');
}

function normalizeFailureOutput(text) {
  return String(text || '')
    .replace(/\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)/g, '')
    .replace(/\\u001b\\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\\u001b[@-Z\\\\-_]/g, '')
    .replace(/\\bduration_ms\\s*[:=]\\s*\\d+(?:\\.\\d+)?\\b/gi, 'duration_ms: <ms>')
    .replace(/\\b\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?\\b/g, '<ts>')
    .replace(/\\b\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?\\b/g, '<time>')
    .replace(/\\b\\d+(?:\\.\\d+)?\\s*(?:ms|s|sec|secs|seconds|m|min|mins|minutes)\\b/gi, '<dur>')
    .replace(/\\b0x[0-9a-f]+\\b/gi, '<hex>')
    .replace(/\\/tmp\\/[A-Za-z0-9._-]+/g, '/tmp/<tmp>')
    .replace(/:(\\d+):(\\d+)/g, ':<line>:<col>')
    .replace(/[ \\t]+$/gm, '')
    .replace(/\\s+/g, ' ')
    .trim();
}

function sigOf(cmd, out) {
  const tail = String(out || '').slice(-HASH_TAIL_BYTES);
  const norm = String(cmd || '').trim() + '::' + normalizeFailureOutput(tail);
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

function computeWorkspaceTreeHash(effectiveCmdKey = '') {
  const absDir = REPO_ROOT;
  const hash = createHash('sha256');
  if (effectiveCmdKey) {
    hash.update('verify_cmd:' + effectiveCmdKey + '\\n');
  }
  if (fs.existsSync(path.join(absDir, '.git'))) {
    try {
      let head = 'no-head';
      try {
        head = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: absDir,
          stdio: ['ignore', 'pipe', 'ignore'],
          encoding: 'utf8',
          timeout: 3000,
          maxBuffer: MAX_BUFFER_BYTES,
        }).trim();
      } catch {
        // unborn HEAD
      }
      hash.update('head:' + head + '\\n');
      const status = execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
        cwd: absDir,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: MAX_BUFFER_BYTES,
      });
      const lines = status
        .split(/\\r?\\n/)
        .filter((l) => l.length > 3)
        .filter((l) => {
          const rel = l.slice(3).replace(/^"|"$/g, '');
          return !rel.startsWith('.harness/') && rel !== '.harness';
        })
        .sort();
      for (const line of lines) {
        const rel = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
        hash.update('st:' + line + '\\n');
        const full = path.join(absDir, rel);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            if (st.size <= 262144) hash.update(fs.readFileSync(full));
            else hash.update('size:' + st.size + ':mtime:' + Math.trunc(st.mtimeMs));
          }
        } catch {
          hash.update('deleted');
        }
        hash.update('\\n');
      }
      return hash.digest('hex').slice(0, 16);
    } catch {
      // fall through to filesystem walk
    }
  }
  const files = [];
  function walk(dir, depth = 0) {
    if (depth > 10) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (TREE_IGNORE_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile()) files.push(full);
    }
  }
  walk(absDir);
  for (const full of files) {
    const rel = path.relative(absDir, full);
    hash.update('f:' + rel + ':');
    try {
      const st = fs.statSync(full);
      if (st.size <= 262144) hash.update(fs.readFileSync(full));
      else hash.update('size:' + st.size + ':mtime:' + Math.trunc(st.mtimeMs));
    } catch {
      hash.update('unreadable');
    }
    hash.update('\\n');
  }
  return hash.digest('hex').slice(0, 16);
}

function scrubSecrets(text) {
  return String(text || '')
    .replace(/(?:^|[\\s"'\`/\\\\(=:,;])\\.env(?:\\.[A-Za-z0-9_.-]+)?(?=$|[\\s"'\`/\\\\):,;])/gi, ' [REDACTED_ENV]')
    .replace(/operator\\.local\\.json/gi, '[REDACTED_LOCAL_CONFIG]')
    .replace(/\\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_-]*/g, '[REDACTED_GH_TOKEN]')
    .replace(/\\bapify_api_[A-Za-z0-9_-]*/gi, '[REDACTED_APIFY_TOKEN]')
    .replace(/\\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]*/gi, '[REDACTED_STRIPE_KEY]')
    .replace(/\\bATATT[A-Za-z0-9_=-]*/g, '[REDACTED_ATLASSIAN_TOKEN]')
    .replace(/\\bBearer\\s+\\S+/gi, '[REDACTED_BEARER_AUTH]')
    .replace(/\\bsk-(?:ant|proj)-[A-Za-z0-9_-]+/gi, '[REDACTED_AI_KEY]')
    .replace(/\\bAKIA[0-9A-Z]{16}\\b/g, '[REDACTED_AWS_KEY]')
    .replace(/-----BEGIN\\s+(?:[A-Z0-9 ]+\\s+)?PRIVATE\\s+KEY-----[\\s\\S]*$/g, '[REDACTED_PRIVATE_KEY]');
}

function appendCircuitBreakerFailure(cmd, reason, attempts, sig, out) {
  if (process.env.HARNESS_DISABLE_FAILURE_LOG === '1') return;
  if (!FORCE_LOG_FAILURE && !fs.existsSync(HARNESS_DIR)) return;
  try {
    fs.mkdirSync(HARNESS_DIR, { recursive: true });
    const existingLines = fs.existsSync(FAILURE_LOG_PATH)
      ? fs.readFileSync(FAILURE_LOG_PATH, 'utf8').split(/\\r?\\n/).filter((l) => l.trim().length > 0)
      : [];
    let maxNum = 0;
    for (const line of existingLines) {
      try {
        const parsed = JSON.parse(line);
        const m = typeof parsed.id === 'string' && parsed.id.match(/^fail-(\\d{3,})$/);
        if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
      } catch {
        // ignore historical malformed lines
      }
    }
    const id = \`fail-\${String(Math.max(maxNum, existingLines.length) + 1).padStart(3, '0')}\`;
    const excerpt = scrubSecrets(normalizeFailureOutput(out)).slice(0, 200);
    const record = {
      id,
      ts: new Date().toISOString(),
      category: reason === 'TIMEOUT' ? 'verify-timeout' : 'loop-breaker',
      layer: 'loop',
      issue: \`Verify loop \${reason === 'TIMEOUT' ? 'timed out' : 'circuit-breaker tripped'} (\${reason}) on "\${scrubSecrets(cmd)}" (attempts=\${attempts}, sig=\${sig}): \${excerpt}\`.slice(0, 500),
      fix: '',
      status: 'open',
      promotedRuleId: null,
    };
    fs.appendFileSync(FAILURE_LOG_PATH, JSON.stringify(record) + '\\n', 'utf8');
  } catch {
    // never crash on failure-log I/O errors
  }
}

if (RESET_BREAKER) {
  saveState(emptyState({ status: 'RESET', resetAt: new Date().toISOString() }));
  if (!TASK_ID && !SESSION_ID && fs.existsSync(HARNESS_DIR)) {
    for (const name of fs.readdirSync(HARNESS_DIR)) {
      if (/^loop-state\\.s-[0-9a-f]+\\.json$/i.test(name)) {
        fs.rmSync(path.join(HARNESS_DIR, name), { force: true });
      }
    }
  }
  console.error('[HarnessKit] Circuit breaker reset and re-armed.');
  process.exit(0);
}

const HOOK_INPUT = await readHookStdin();
const STOP_HOOK_ACTIVE = Boolean(HOOK_INPUT && HOOK_INPUT.stop_hook_active === true);
if (!SESSION_ID && typeof HOOK_INPUT?.session_id === 'string' && HOOK_INPUT.session_id.trim()) {
  SESSION_ID = HOOK_INPUT.session_id.trim();
  STATE_PATH = resolveStatePath(TASK_ID, SESSION_ID);
}

const RUNTIME = resolveRuntimeCommands();
if (RUNTIME.noop) {
  console.error(
    \`[HarnessKit VERIFY_CMD_IS_NOOP] .harness/verify.cmd contains a no-op stub (\${(RUNTIME.noopLines || []).join(', ') || 'empty'}).\\n\` +
    'Replace it with a real test or typecheck command. Failing closed (exit 2).'
  );
  process.exit(2);
}
if (RUNTIME.unconfigured || !Array.isArray(RUNTIME.commands) || RUNTIME.commands.length === 0) {
  console.error(
    '[HarnessKit VERIFY_CMD_UNCONFIGURED] No test runner was auto-detected for this repo.\\n' +
    'Configure your real verify command via .harness/verify.cmd, HARNESS_VERIFY_CMD, or COMMANDS in .harness/verify-loop.mjs.\\n' +
    'Failing closed (exit 2) so unverified code cannot silently pass.'
  );
  process.exit(2);
}

const EFFECTIVE_VERIFY_KEY = RUNTIME.commands.join('\\n');

// In --claude-stop-adapter mode, stay released until repo files or effective verify command change (or --reset-breaker is run)
if (CLAUDE_STOP_ADAPTER) {
  const preState = loadState();
  const currentTreeHash = computeWorkspaceTreeHash(EFFECTIVE_VERIFY_KEY);
  const releasedHash = preState.releasedTreeHash || (preState.tripped ? preState.trippedTreeHash : null);

  if (preState.tripped && releasedHash && currentTreeHash === releasedHash) {
    const reasonLabel = preState.exitReason || preState.trippedReason || 'breaker tripped';
    emitStopAdapterRelease(
      \`HarnessKit circuit breaker tripped (\${reasonLabel}). Verification paused until repo files change or --reset-breaker is run.\`
    );
    console.error(
      \`[HarnessKit Circuit Breaker] Staying released for unchanged workspace (\${releasedHash}, reason=\${reasonLabel}). Edit repo files or run --reset-breaker to re-arm.\`
    );
    process.exit(0);
  }

  if (STOP_HOOK_ACTIVE && preState.treeHash && currentTreeHash === preState.treeHash && preState.status !== 'PASSED' && preState.status !== 'IDLE' && preState.status !== 'RESET') {
    preState.releasedTreeHash = currentTreeHash;
    saveState(preState);
    emitStopAdapterRelease(
      \`HarnessKit circuit breaker paused (stop_hook_active with unchanged files, tree=\${currentTreeHash}). Verification paused until repo files change or --reset-breaker is run.\`
    );
    console.error(
      \`[HarnessKit Circuit Breaker] stop_hook_active=true with unchanged workspace (\${currentTreeHash}). Staying released until files change.\`
    );
    process.exit(0);
  }
}

// On Windows spawnSync's timeout kills only cmd.exe. Its children can keep
// running tests and holding the workspace after the verifier has returned.
${runWindowsCommand.toString()}

for (const cmd of RUNTIME.commands) {
  const run = process.platform === 'win32' ? await runWindowsCommand(cmd, REPO_ROOT, CMD_TIMEOUT_MS, MAX_BUFFER_BYTES) : spawnSync(cmd, {
    cwd: REPO_ROOT,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: CMD_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
  });

  if (run.status === 0 && !run.error) {
    continue;
  }

  const errCode = run.error?.code || null;
  const errMsg = run.error?.message || '';
  const rawStdout = typeof run.stdout === 'string' ? run.stdout : '';
  const rawStderr = typeof run.stderr === 'string' ? run.stderr : '';
  const combinedTail = [rawStdout, rawStderr, errMsg].filter(Boolean).join('\\n').slice(-HASH_TAIL_BYTES);
  const out = combinedTail.slice(-2000);
  const stderrTail = rawStderr.slice(-2000);

  const isOverflow = errCode === 'ENOBUFS' || /maxBuffer/i.test(errMsg);
  const isTimeout =
    !isOverflow && (errCode === 'ETIMEDOUT' || run.signal === 'SIGTERM' || run.signal === 'SIGKILL');
  const isMissingExecutable =
    !isOverflow &&
    !isTimeout &&
    (errCode === 'ENOENT' ||
      run.status === 127 ||
      /not found|is not recognized as an internal or external command|cannot find the path/i.test(stderrTail));
  const failureKind = isOverflow
    ? 'OUTPUT_OVERFLOW'
    : isTimeout
      ? 'TIMEOUT'
      : isMissingExecutable
        ? 'MISSING_EXECUTABLE'
        : 'NONZERO_EXIT';

  const sig = sigOf(cmd, combinedTail);
  const treeHash = computeWorkspaceTreeHash(EFFECTIVE_VERIFY_KEY);
  const nowIso = new Date().toISOString();
  const state = loadState();
  const iterEntry = {
    at: nowIso,
    command: cmd,
    signature: sig,
    treeHash,
    failureKind,
    exitCode: run.status,
    timedOut: isTimeout,
  };

  // Distinct OUTPUT_OVERFLOW and TIMEOUT handling: never mislabel as oscillation or stall
  if (isOverflow || isTimeout) {
    const kind = isOverflow ? 'OUTPUT_OVERFLOW' : 'TIMEOUT';
    state.iterations.push(iterEntry);
    state.iterations = state.iterations.slice(-25);
    state.status = kind;
    state.exitReason = kind;
    state.failureKind = kind;
    state.fingerprint = sig;
    state.treeHash = treeHash;
    state.releasedTreeHash = CLAUDE_STOP_ADAPTER ? treeHash : null;
    state.taskId = TASK_ID || null;
    state.tripped = true;
    state.trippedReason = kind;
    state.trippedAt = nowIso;
    state.trippedFingerprint = sig;
    state.trippedSignature = sig;
    state.trippedTreeHash = treeHash;
    if (isTimeout) state.timeoutMs = CMD_TIMEOUT_MS;
    if (isOverflow) state.maxBufferBytes = MAX_BUFFER_BYTES;
    state.escalationEmitted = CLAUDE_STOP_ADAPTER;
    saveState(state);
    appendCircuitBreakerFailure(cmd, kind, state.iterations.length, sig, out);

    if (!CLAUDE_STOP_ADAPTER) {
      if (isOverflow) {
        console.error(
          \`[HarnessKit Strict Verifier] OUTPUT_OVERFLOW (status=OUTPUT_OVERFLOW, exitReason=OUTPUT_OVERFLOW, maxBuffer=\${MAX_BUFFER_BYTES} bytes).\\n\` +
          \`Command exceeded output buffer: \${cmd}\\n\` +
          \`Raise HARNESS_VERIFY_MAX_BUFFER or reduce verbose test output.\\n\${out}\`
        );
      } else {
        console.error(
          \`[HarnessKit Strict Verifier] TIMEOUT (status=TIMEOUT, exitReason=TIMEOUT, timeoutMs=\${CMD_TIMEOUT_MS}, attempts=\${state.iterations.length}).\\n\` +
          \`Command timed out: \${cmd}\\n\` +
          \`Raise HARNESS_VERIFY_TIMEOUT_MS if this test suite legitimately needs longer.\\n\${out}\`
        );
      }
      process.exit(1);
    }

    const stopMsg = isOverflow
      ? \`HarnessKit verification exceeded output buffer limit (\${MAX_BUFFER_BYTES} bytes, status: OUTPUT_OVERFLOW). Verification paused until repo files change or --reset-breaker is run.\`
      : \`HarnessKit verification timed out after \${CMD_TIMEOUT_MS}ms (status: TIMEOUT). Verification paused until repo files change or --reset-breaker is run.\`;
    emitStopAdapterRelease(stopMsg);
    console.error(
      \`[HarnessKit Verifier] \${kind} on "\${cmd}". State persisted as \${kind} in \${path.relative(REPO_ROOT, STATE_PATH)}.\`
    );
    process.exit(0);
  }

  // Handling when a previous trip is still recorded
  if (state.tripped) {
    const prevSig = state.trippedFingerprint || state.trippedSignature || state.fingerprint;
    const prevTree = state.releasedTreeHash || state.trippedTreeHash;
    const sameFailure = Boolean(prevSig) && sig === prevSig;
    const sameTree = Boolean(prevTree) && treeHash === prevTree;

    if (!sameFailure || !sameTree) {
      const rearmReason =
        !sameFailure && !sameTree
          ? 'new failure signature and workspace changed'
          : !sameFailure
            ? 'new failure signature'
            : 'workspace changed';
      saveState(
        emptyState({
          status: 'FAILING',
          failureKind,
          fingerprint: sig,
          treeHash,
          iterations: [iterEntry],
          rearmedAt: nowIso,
          rearmReason,
        })
      );
      console.error(
        \`[HarnessKit Circuit Breaker] Re-armed (\${rearmReason}). Failing closed (exit 2) so new regressions are never silently passed.\\n\` +
        \`Verification failed [\${failureKind}] on "\${cmd}" (attempt 1/\${MAX_ITERATIONS}, sig \${sig}):\\n\\n\${out}\`
      );
      process.exit(2);
    }

    if (!CLAUDE_STOP_ADAPTER) {
      console.error(
        \`[HarnessKit Strict Verifier] FAILED_BREAKER_TRIPPED (\${state.exitReason || state.trippedReason}, failureKind=\${failureKind}, sig=\${sig}, tree=\${prevTree}).\\n\` +
        \`Strict mode NEVER returns exit 0 on failure. Exiting 1.\\nLast failed command: \${cmd}\\n\${out}\`
      );
      process.exit(1);
    }

    state.releasedTreeHash = treeHash;
    saveState(state);
    emitStopAdapterRelease(
      \`HarnessKit circuit breaker tripped (\${state.exitReason || state.trippedReason}). Verification paused until repo files change or --reset-breaker is run.\`
    );
    console.error(
      \`[HarnessKit Circuit Breaker] Staying released for unchanged workspace (\${prevTree}, sig=\${sig}). Edit repo files or run --reset-breaker to re-arm.\`
    );
    process.exit(0);
  }

  state.iterations.push(iterEntry);
  state.iterations = state.iterations.slice(-25);

  const sigs = state.iterations.map((i) => i.signature);
  let same = 0;
  for (let i = sigs.length - 1; i >= 0 && sigs[i] === sig; i--) same++;
  const oscillating =
    sigs.length >= 4 &&
    sigs[sigs.length - 1] === sigs[sigs.length - 3] &&
    sigs[sigs.length - 2] === sigs[sigs.length - 4] &&
    sigs[sigs.length - 1] !== sigs[sigs.length - 2];

  if (same >= MAX_SAME_ERROR || oscillating || state.iterations.length >= MAX_ITERATIONS) {
    const reason = oscillating
      ? 'oscillating'
      : same >= MAX_SAME_ERROR
        ? \`stalled \${same}x\`
        : \`max-iterations \${state.iterations.length}/\${MAX_ITERATIONS}\`;
    state.status = 'FAILED_BREAKER_TRIPPED';
    state.exitReason = reason;
    state.failureKind = failureKind;
    state.fingerprint = sig;
    state.treeHash = treeHash;
    state.releasedTreeHash = CLAUDE_STOP_ADAPTER ? treeHash : null;
    state.taskId = TASK_ID || null;
    state.tripped = true;
    state.trippedReason = reason;
    state.trippedAt = nowIso;
    state.trippedFingerprint = sig;
    state.trippedSignature = sig;
    state.trippedTreeHash = treeHash;
    state.escalationEmitted = CLAUDE_STOP_ADAPTER;
    saveState(state);
    appendCircuitBreakerFailure(cmd, reason, state.iterations.length, sig, out);

    if (!CLAUDE_STOP_ADAPTER) {
      console.error(
        \`[HarnessKit Strict Verifier] FAILED_BREAKER_TRIPPED (reason=\${reason}, failureKind=\${failureKind}, attempts=\${state.iterations.length}, sig=\${sig}).\\n\` +
        \`Strict CI mode ALWAYS exits non-zero (exit 1) on failure/timeout/breaker trip.\\n\` +
        \`Last failed command: \${cmd}\\n\${out}\`
      );
      process.exit(1);
    }

    emitStopAdapterRelease(
      \`HarnessKit circuit breaker tripped (\${reason}). Verification paused until repo files change or --reset-breaker is run.\`
    );
    console.error(
      \`[HarnessKit Circuit Breaker] Stopping Claude Stop-hook loop to protect token budget (reason=\${reason}, failureKind=\${failureKind}, attempts=\${state.iterations.length}, same=\${same}, oscillating=\${oscillating}, sig=\${sig}).\\n\` +
      \`State persisted as FAILED_BREAKER_TRIPPED in \${path.relative(REPO_ROOT, STATE_PATH)}.\\n\` +
      \`Verification paused until repo files change or --reset-breaker is run.\\n\` +
      \`Last failed command: \${cmd}\\n\${out}\`
    );
    process.exit(0);
  }

  state.status = 'FAILING';
  state.failureKind = failureKind;
  state.fingerprint = sig;
  state.treeHash = treeHash;
  saveState(state);
  console.error(
    \`[HarnessKit Verifier] Verification failed [\${failureKind}] on "\${cmd}" (attempt \${state.iterations.length}/\${MAX_ITERATIONS}, sig \${sig}). Fix the errors below:\\n\\n\${out}\`
  );
  process.exit(2);
}

saveState(
  emptyState({
    status: 'PASSED',
    failureKind: null,
    treeHash: computeWorkspaceTreeHash(EFFECTIVE_VERIFY_KEY),
    lastPassedAt: new Date().toISOString(),
  })
);
process.exit(0);
`;
}

const REQUIRED_SETTINGS_ENV = {
  CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: '8',
  HARNESS_MAX_ITERATIONS: '8',
  HARNESS_MAX_SAME_ERROR: '3',
};

function buildStopHookEntry() {
  return {
    hooks: [
      {
        type: 'command',
        command: CLAUDE_STOP_HOOK_COMMAND,
      },
    ],
  };
}

/**
 * Merge HarnessKit's required deny walls, env caps, and $CLAUDE_PROJECT_DIR Stop hook
 * into an existing `.claude/settings.json` (JSON or JSONC) while preserving all existing
 * rules, URLs, trailing commas, and comments verbatim.
 */
export function mergeClaudeSettings(existingRaw = null, existingSettings = null) {
  if (typeof existingRaw !== 'string' || existingRaw.trim().length === 0) {
    const fresh = {
      permissions: {
        deny: [...DEFAULT_DENY_RULES],
      },
      env: { ...REQUIRED_SETTINGS_ENV },
      hooks: {
        Stop: [buildStopHookEntry()],
      },
    };
    return JSON.stringify(fresh, null, 2) + '\n';
  }

  const parsed = existingSettings || parseJsonc(existingRaw);
  let text = existingRaw;

  // 1. permissions.deny
  if (!parsed.permissions || typeof parsed.permissions !== 'object' || Array.isArray(parsed.permissions)) {
    text = setJsoncObjectProperty(text, [], 'permissions', { deny: [...DEFAULT_DENY_RULES] });
  } else if (!Array.isArray(parsed.permissions.deny)) {
    text = setJsoncObjectProperty(text, ['permissions'], 'deny', [...DEFAULT_DENY_RULES]);
  } else {
    const existingDenySet = new Set(parsed.permissions.deny);
    const missingDeny = DEFAULT_DENY_RULES.filter((rule) => !existingDenySet.has(rule));
    if (missingDeny.length > 0) {
      text = appendJsoncArrayItems(text, ['permissions', 'deny'], missingDeny);
    }
  }

  // 2. env defaults
  if (!parsed.env || typeof parsed.env !== 'object' || Array.isArray(parsed.env)) {
    text = setJsoncObjectProperty(text, [], 'env', { ...REQUIRED_SETTINGS_ENV });
  } else {
    for (const [key, val] of Object.entries(REQUIRED_SETTINGS_ENV)) {
      if (parsed.env[key] === undefined) {
        text = setJsoncObjectProperty(text, ['env'], key, val);
      }
    }
  }

  // 3. hooks.Stop ($CLAUDE_PROJECT_DIR adapter)
  if (!parsed.hooks || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks)) {
    text = setJsoncObjectProperty(text, [], 'hooks', { Stop: [buildStopHookEntry()] });
  } else if (!Array.isArray(parsed.hooks.Stop)) {
    text = setJsoncObjectProperty(text, ['hooks'], 'Stop', [buildStopHookEntry()]);
  } else {
    const hasOurStop = parsed.hooks.Stop.some((entry) => JSON.stringify(entry).includes('verify-loop.mjs'));
    if (!hasOurStop) {
      text = appendJsoncArrayItems(text, ['hooks', 'Stop'], [buildStopHookEntry()]);
    }
  }

  // Self-verify merged JSONC parses cleanly before returning
  parseJsonc(text);
  return text;
}

function buildGraphJson(stack) {
  const verifyCmd = resolvePrimaryVerifyCommand(stack) || 'node .harness/verify-loop.mjs --strict';
  return (
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        name: 'repo-delivery-graph',
        description:
          'Level 5-6 DAG execution graph with parallel workstreams, exit-code-2 verification loop, independent fresh-context evaluator, and human release gate.',
        sharedState: ['.harness/features.json', '.harness/progress.md'],
        budgetPolicy: {
          maxLoopIterations: 8,
          maxSameErrorRetries: 3,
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
  const primaryCmd = resolvePrimaryVerifyCommand(stack);
  const lines = [
    '#!/usr/bin/env bash',
    '# HarnessKit — Deterministic Session Boot Script',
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
  if (primaryCmd) {
    lines.push(primaryCmd);
  } else {
    lines.push('echo "HarnessKit [VERIFY_CMD_UNCONFIGURED]: configure your test command in .harness/init.sh" >&2; exit 2');
  }
  return lines.join('\n') + '\n';
}

function buildTeamBuilderAgentMd(stack) {
  const verifyCmd = resolvePrimaryVerifyCommand(stack) || 'node .harness/verify-loop.mjs --strict';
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

function inspectExistingSettings(absDir) {
  const existingSettingsPath = path.join(absDir, '.claude/settings.json');
  if (!fs.existsSync(existingSettingsPath)) {
    return { status: 'missing', settings: null, raw: null };
  }
  const raw = fs.readFileSync(existingSettingsPath, 'utf8');
  try {
    const parsed = parseJsonc(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        status: 'unparseable',
        settings: null,
        raw,
        error: 'Expected top-level JSON object in .claude/settings.json',
      };
    }
    return { status: 'ok', settings: parsed, raw };
  } catch (err) {
    return {
      status: 'unparseable',
      settings: null,
      raw,
      error: err?.message || String(err),
    };
  }
}

function buildSettingsSpecOrBackup(absDir, { dryRun = false } = {}) {
  const inspected = inspectExistingSettings(absDir);
  if (inspected.status === 'unparseable') {
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const backupRel = `.claude/settings.json.bak.${ts}`;
    if (!dryRun) {
      const backupAbs = path.join(absDir, backupRel);
      fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
      fs.writeFileSync(backupAbs, inspected.raw, 'utf8');
    }
    const warning =
      `SETTINGS_PARSE_ERROR: Existing .claude/settings.json could not be parsed even as JSONC (${inspected.error}). ` +
      `Preserved original file intact and wrote backup to ${backupRel}. Fix syntax manually and re-run.`;
    return {
      spec: null,
      skippedRel: '.claude/settings.json',
      backupRel,
      warning,
    };
  }

  const mergedContent = mergeClaudeSettings(inspected.raw, inspected.settings);
  let backupRel = null;

  if (inspected.status === 'ok' && mergedContent !== inspected.raw) {
    backupRel = '.claude/settings.json.bak';
    if (!dryRun) {
      const backupAbs = path.join(absDir, backupRel);
      fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
      fs.writeFileSync(backupAbs, inspected.raw, 'utf8');
    }
  }

  return {
    spec: {
      rel: '.claude/settings.json',
      content: mergedContent,
      mergeExisting: true,
    },
    skippedRel: null,
    backupRel,
    warning: null,
  };
}

function ensureGitignoreEntries(absDir, entries, { dryRun = false } = {}) {
  const gitignorePath = path.join(absDir, '.gitignore');
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const existingLines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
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

function buildStarterFileSpecs(absDir, stack, { dryRun = false } = {}) {
  const settingsOutcome = buildSettingsSpecOrBackup(absDir, { dryRun });
  const specs = [];
  if (settingsOutcome.spec) {
    specs.push(settingsOutcome.spec);
  }
  specs.push(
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
    }
  );
  return { specs, settingsOutcome };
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
                verificationCommand: resolvePrimaryVerifyCommand(stack) || 'node .harness/verify-loop.mjs --strict',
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

/**
 * Lean `--minimal` preset: installs ONLY the two highest-leverage guardrails
 * (.claude/settings.json deny walls + Stop hook, and .harness/verify-loop.mjs)
 * for small/game repos with zero extra ceremony.
 */
export function minimalRepo(repoDir, { dryRun = false, force = false } = {}) {
  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const settingsOutcome = buildSettingsSpecOrBackup(absDir, { dryRun });
  const specs = [];
  if (settingsOutcome.spec) {
    specs.push(settingsOutcome.spec);
  }
  specs.push({
    rel: '.harness/verify-loop.mjs',
    content: buildVerifyLoopScript(stack),
    executable: true,
  });

  const { written, skipped } = writeFileSpecs(absDir, specs, { dryRun, force });
  const warnings = [];
  if (settingsOutcome.skippedRel) {
    skipped.push(settingsOutcome.skippedRel);
    warnings.push(settingsOutcome.warning);
  }
  const hasVerifyCmd = Boolean(stack.typecheckCommand || stack.lintCommand || stack.testCommand);
  if (!hasVerifyCmd) {
    warnings.push(
      'VERIFY_CMD_UNCONFIGURED: No test runner auto-detected. .harness/verify-loop.mjs installed in fail-closed mode (exit 2) until you configure COMMANDS.'
    );
  }

  return {
    repoDir: absDir,
    tier: 'minimal',
    dryRun,
    stack,
    written,
    skipped,
    warnings,
    ...(settingsOutcome.backupRel ? { settingsBackup: settingsOutcome.backupRel } : {}),
    nextStep: hasVerifyCmd
      ? 'Minimal guardrails active (.claude/settings.json deny walls + .harness/verify-loop.mjs).'
      : 'Edit COMMANDS in .harness/verify-loop.mjs and set VERIFY_CMD_UNCONFIGURED = false to activate automated verification.',
  };
}

export function quickstartRepo(repoDir, { dryRun = false, force = false } = {}) {
  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const before = auditRepo(absDir);
  const stack = before.stack;
  const { specs, settingsOutcome } = buildStarterFileSpecs(absDir, stack, { dryRun });
  const { written, skipped } = writeFileSpecs(absDir, specs, { dryRun, force });
  const warnings = [];
  if (settingsOutcome.skippedRel) {
    skipped.push(settingsOutcome.skippedRel);
    warnings.push(settingsOutcome.warning);
  }
  if (!stack.typecheckCommand && !stack.lintCommand && !stack.testCommand) {
    warnings.push(
      'VERIFY_CMD_UNCONFIGURED: No test runner auto-detected. .harness/verify-loop.mjs installed in fail-closed mode (exit 2) until configured.'
    );
  }

  const gi = ensureGitignoreEntries(
    absDir,
    [
      '.harness/operator.local.json',
      '.harness/.loop-state.json',
      '.harness/loop-state.*.json',
    ],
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
    warnings,
    ...(settingsOutcome.backupRel ? { settingsBackup: settingsOutcome.backupRel } : {}),
    before: {
      enforcedCount: before.enforced.length,
      missingCount: before.missing.length,
      maturityLevel: before.maturityLevel,
      maturityLabel: before.maturityLabel,
      score: before.score,
      ruleTrapCount: before.ruleTraps.length,
    },
    after: after
      ? {
          enforcedCount: after.enforced.length,
          missingCount: after.missing.length,
          maturityLevel: after.maturityLevel,
          maturityLabel: after.maturityLabel,
          score: after.score,
          ruleTrapCount: after.ruleTraps.length,
        }
      : null,
    nextStep: 'Run `harnesskit prove .` to verify your installed guards locally, or `harnesskit upgrade --tier team` when you need a multi-agent DAG graph.',
  };
}

export function formatQuickstartSummary(res) {
  const stackName = res.stack.languages.length ? res.stack.languages.join(', ') : 'generic';
  const testDesc =
    resolvePrimaryVerifyCommand(res.stack) || 'no test command detected yet (fail-closed sentinel installed)';
  const lines = [
    `HarnessKit 60-Second Quickstart (${res.dryRun ? 'DRY RUN' : 'Starter Pack Ready'})`,
    ``,
    `1. Detected: ${stackName} project (${testDesc}). Found ${res.before.ruleTrapCount} unprotected rule(s) in instruction files.`,
    `2. Protected: Blocked .env/secret reads, self-tampering on harness files, and destructive git/shell commands; wired an automatic test loop that stops after 3 identical errors or 8 retries; added a session progress ledger; and gitignored optional personal preferences (.harness/operator.local.json).`,
  ];

  if (res.after) {
    lines.push(
      `3. Result: Enforced ${res.before.enforcedCount} -> ${res.after.enforcedCount} | Unprotected traps: ${res.before.ruleTrapCount} -> ${res.after.ruleTrapCount}.`
    );
  } else {
    lines.push(`3. Preview: Would write ${res.written.length} starter file(s): ${res.written.join(', ')}.`);
  }

  if (Array.isArray(res.warnings) && res.warnings.length > 0) {
    lines.push(``, `Warnings:`);
    for (const w of res.warnings) {
      lines.push(`  - ${w}`);
    }
  }

  lines.push(``, `Next step: ${res.nextStep}`);
  return lines.join('\n') + '\n';
}

export function upgradeRepo(repoDir, { tier = 'team', dryRun = false, force = false } = {}) {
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
  const warnings = [];

  // Ensure Starter files exist without clobbering customized files
  const { specs: starterSpecs, settingsOutcome } = buildStarterFileSpecs(absDir, stack, { dryRun });
  const starterRes = writeFileSpecs(absDir, starterSpecs, { dryRun, force });
  written.push(...starterRes.written);
  skipped.push(...starterRes.skipped);
  if (settingsOutcome.skippedRel) {
    skipped.push(settingsOutcome.skippedRel);
    warnings.push(settingsOutcome.warning);
  }

  const gi = ensureGitignoreEntries(
    absDir,
    [
      '.harness/operator.local.json',
      '.harness/.loop-state.json',
      '.harness/loop-state.*.json',
    ],
    { dryRun }
  );
  if (gi.updated) written.push(gi.rel);
  else skipped.push(gi.rel);

  // Add Team files without clobbering existing customized files
  const teamRes = writeFileSpecs(absDir, buildTeamFileSpecs(stack), { dryRun, force });
  written.push(...teamRes.written);
  skipped.push(...teamRes.skipped);

  const nextStep =
    'Team tier active (DAG graph, init.sh, features.json, Builder & read-only Reviewer agents). Run `harnesskit prove .` and `harnesskit graph .harness/graph.json --strict-gates`.';

  const after = dryRun ? null : auditRepo(absDir);

  return {
    repoDir: absDir,
    tier: normalizedTier,
    dryRun,
    stack,
    written,
    skipped,
    warnings,
    ...(settingsOutcome.backupRel ? { settingsBackup: settingsOutcome.backupRel } : {}),
    before: {
      enforcedCount: before.enforced.length,
      missingCount: before.missing.length,
      maturityLevel: before.maturityLevel,
      maturityLabel: before.maturityLabel,
      score: before.score,
    },
    after: after
      ? {
          enforcedCount: after.enforced.length,
          missingCount: after.missing.length,
          maturityLevel: after.maturityLevel,
          maturityLabel: after.maturityLabel,
          score: after.score,
          warnings: after.warnings,
        }
      : null,
    nextStep,
  };
}

export function scaffoldRepo(
  repoDir,
  { tier = null, minimal = false, dryRun = false, force = false } = {}
) {
  if (minimal) {
    return minimalRepo(repoDir, { dryRun, force });
  }
  if (tier) {
    return upgradeRepo(repoDir, { tier, dryRun, force });
  }

  const absDir = path.resolve(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const stack = detectRepoStack(absDir);
  const settingsOutcome = buildSettingsSpecOrBackup(absDir, { dryRun });

  const filesToWrite = [];
  if (settingsOutcome.spec) {
    filesToWrite.push(settingsOutcome.spec);
  }
  filesToWrite.push(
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
                verificationCommand: resolvePrimaryVerifyCommand(stack) || 'node .harness/verify-loop.mjs --strict',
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
        `- Initialized HarnessKit scaffolding (deny walls, exit-code-2 Stop hook, DAG graph, session handoff).\n`,
    },
    {
      rel: '.harness/init.sh',
      content: buildInitScript(stack),
      executable: true,
    }
  );

  const { written, skipped } = writeFileSpecs(absDir, filesToWrite, { dryRun, force });
  const warnings = [];
  if (settingsOutcome.skippedRel) {
    skipped.push(settingsOutcome.skippedRel);
    warnings.push(settingsOutcome.warning);
  }
  if (!stack.typecheckCommand && !stack.lintCommand && !stack.testCommand) {
    warnings.push(
      'VERIFY_CMD_UNCONFIGURED: No test runner auto-detected. .harness/verify-loop.mjs installed in fail-closed mode (exit 2) until configured.'
    );
  }

  const gi = ensureGitignoreEntries(
    absDir,
    [
      '.harness/operator.local.json',
      '.harness/.loop-state.json',
      '.harness/loop-state.*.json',
    ],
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
    warnings,
    ...(settingsOutcome.backupRel ? { settingsBackup: settingsOutcome.backupRel } : {}),
  };
}
