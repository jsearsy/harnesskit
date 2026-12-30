/**
 * HarnessKit v2.0.1 — Zero-Copy Built-In Verification Hook Runner.
 *
 * Shared engine backing `harnesskit verify-hook` (and Claude Code plugin `hooks/hooks.json`):
 *   - Full 64 KB normalized output hashing (no 600-char prefix truncation stall bug)
 *   - Session-scoped circuit-breaker state via Stop-hook stdin `session_id`
 *   - Rejects no-op `.harness/verify.cmd` stubs (`VERIFY_CMD_IS_NOOP`, fail closed)
 *   - Distinguishes TIMEOUT, OUTPUT_OVERFLOW, MISSING_EXECUTABLE, and NONZERO_EXIT
 *   - Stays released in `--claude-stop-adapter` mode while workspace tree is unchanged
 *   - Always exits non-zero in `--strict` (default) mode on failure/timeout/breaker trip
 */

import { runWindowsCommand } from './windows-command.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectRepoStack, inspectVerifyCmdFile } from './audit.mjs';
import {
  HASH_TAIL_BYTES,
  computeWorkspaceTreeHash,
  hashFailure,
  normalizeFailureOutput,
  resolveLoopStatePath,
  sanitizeTaskId,
} from './convergence.mjs';
import { parseJsonc } from './jsonc.mjs';

function detectWorktreeTaskId(repoRoot) {
  try {
    const dotGit = path.join(repoRoot, '.git');
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8').trim();
      const m = content.match(/gitdir:\s*(.+)$/im);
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

function emptyState(taskId, sessionId, extra = {}) {
  return {
    status: 'IDLE',
    exitReason: null,
    failureKind: null,
    fingerprint: null,
    treeHash: null,
    releasedTreeHash: null,
    taskId: taskId || null,
    sessionId: sessionId || null,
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

function loadState(statePath, taskId, sessionId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return {
      ...emptyState(taskId, sessionId),
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      iterations: Array.isArray(parsed?.iterations) ? parsed.iterations : [],
    };
  } catch {
    return emptyState(taskId, sessionId);
  }
}

function saveState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function readPkgScripts(repoRoot) {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
    const parsed = parseJsonc(raw);
    return parsed && typeof parsed.scripts === 'object' ? parsed.scripts : null;
  } catch {
    return null;
  }
}

export async function readHookStdin() {
  if (process.stdin.isTTY) return {};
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

function emitStopAdapterRelease(stdout, systemMessage) {
  stdout.write(JSON.stringify({ continue: true, systemMessage }) + '\n');
}

function resetBreakerFiles(repoRoot, taskId, sessionId) {
  const nowIso = new Date().toISOString();
  const statePath = resolveLoopStatePath(repoRoot, taskId, sessionId);
  saveState(statePath, emptyState(taskId, sessionId, { status: 'RESET', resetAt: nowIso }));

  // If resetting without an explicit taskId or sessionId, also clear session-scoped state files
  if (!taskId && !sessionId) {
    const harnessDir = path.join(repoRoot, '.harness');
    if (fs.existsSync(harnessDir)) {
      for (const name of fs.readdirSync(harnessDir)) {
        if (/^loop-state\.s-[0-9a-f]+\.json$/i.test(name)) {
          fs.rmSync(path.join(harnessDir, name), { force: true });
        }
      }
    }
  }
  return statePath;
}

/**
 * Execute the built-in HarnessKit verification hook against a repository.
 */
export async function runVerifyHook({
  repoDir = null,
  strict = false,
  claudeStopAdapter = false,
  taskId = null,
  sessionId = null,
  resetBreaker = false,
  hookInput = null,
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const resolvedRoot = path.resolve(repoDir || env.CLAUDE_PROJECT_DIR || process.cwd());
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    stderr.write(`[HarnessKit] Directory not found: ${resolvedRoot}\n`);
    return { exitCode: 1, status: 'ERROR', repoDir: resolvedRoot };
  }

  const isStopAdapter = Boolean(claudeStopAdapter && !strict);
  const rawTaskId = taskId || env.HARNESS_TASK_ID || detectWorktreeTaskId(resolvedRoot);
  const safeTaskId = sanitizeTaskId(rawTaskId);

  const parsedHookInput =
    hookInput !== null
      ? hookInput
      : isStopAdapter && !resetBreaker
        ? await readHookStdin()
        : {};
  const resolvedSessionId = String(
    sessionId || parsedHookInput?.session_id || env.HARNESS_SESSION_ID || ''
  ).trim();
  const stopHookActive = Boolean(parsedHookInput && parsedHookInput.stop_hook_active === true);
  const statePath = resolveLoopStatePath(resolvedRoot, safeTaskId, resolvedSessionId);

  if (resetBreaker) {
    resetBreakerFiles(resolvedRoot, safeTaskId, resolvedSessionId);
    stderr.write('[HarnessKit] Circuit breaker reset and re-armed.\n');
    return { exitCode: 0, status: 'RESET', statePath, repoDir: resolvedRoot };
  }

  const maxIterations = Number(env.HARNESS_MAX_ITERATIONS || 8);
  const maxSameError = Number(env.HARNESS_MAX_SAME_ERROR || 3);
  const cmdTimeoutMs = Number(env.HARNESS_VERIFY_TIMEOUT_MS || 300000);
  const maxBufferBytes = Number(env.HARNESS_VERIFY_MAX_BUFFER || 32 * 1024 * 1024);

  // Resolve runtime commands: HARNESS_VERIFY_CMD -> .harness/verify.cmd -> detectRepoStack
  let commands = [];
  const envCmd = String(env.HARNESS_VERIFY_CMD || '').trim();
  const pkgScripts = readPkgScripts(resolvedRoot);
  const verifyCmdInfo = inspectVerifyCmdFile(resolvedRoot, pkgScripts);

  if (envCmd) {
    commands = [envCmd];
  } else if (verifyCmdInfo.exists) {
    if (verifyCmdInfo.isNoop) {
      stderr.write(
        `[HarnessKit VERIFY_CMD_IS_NOOP] .harness/verify.cmd contains a no-op stub (${verifyCmdInfo.noopLines.join(', ') || 'empty'}).\n` +
          'Replace it with a real test or typecheck command. Failing closed (exit 2).\n'
      );
      return {
        exitCode: 2,
        status: 'VERIFY_CMD_IS_NOOP',
        statePath,
        repoDir: resolvedRoot,
      };
    }
    commands = verifyCmdInfo.lines;
  } else {
    const stack = detectRepoStack(resolvedRoot);
    commands = [stack.testCommand, stack.typecheckCommand, stack.lintCommand].filter(
      (c) => Boolean(c) && !/cargo\s+clippy\s+--\s+-D\s+warnings/i.test(c)
    );
  }

  if (commands.length === 0) {
    if (isStopAdapter) {
      emitStopAdapterRelease(
        stdout,
        'HarnessKit verify-hook: no verification command configured or auto-detected for this directory. Add .harness/verify.cmd to enforce checks.'
      );
      return {
        exitCode: 0,
        status: 'UNCONFIGURED_SKIP',
        statePath,
        repoDir: resolvedRoot,
      };
    }
    stderr.write(
      '[HarnessKit VERIFY_CMD_UNCONFIGURED] No test or typecheck command auto-detected for this repo.\n' +
        'Configure your verification command in .harness/verify.cmd or HARNESS_VERIFY_CMD. Failing closed (exit 2).\n'
    );
    return {
      exitCode: 2,
      status: 'VERIFY_CMD_UNCONFIGURED',
      statePath,
      repoDir: resolvedRoot,
    };
  }

  const effectiveVerifyKey = commands.join('\n');

  if (isStopAdapter) {
    const preState = loadState(statePath, safeTaskId, resolvedSessionId);
    const currentTreeHash = computeWorkspaceTreeHash(resolvedRoot, { verifyCmd: effectiveVerifyKey });
    const releasedHash = preState.releasedTreeHash || (preState.tripped ? preState.trippedTreeHash : null);

    if (preState.tripped && releasedHash && currentTreeHash === releasedHash) {
      const reasonLabel = preState.exitReason || preState.trippedReason || 'breaker tripped';
      emitStopAdapterRelease(
        stdout,
        `HarnessKit circuit breaker tripped (${reasonLabel}). Verification paused until repo files change or --reset-breaker is run.`
      );
      stderr.write(
        `[HarnessKit Circuit Breaker] Staying released for unchanged workspace (${releasedHash}, reason=${reasonLabel}). Edit repo files or run --reset-breaker to re-arm.\n`
      );
      return { exitCode: 0, status: 'RELEASED', statePath, repoDir: resolvedRoot };
    }

    if (
      stopHookActive &&
      preState.treeHash &&
      currentTreeHash === preState.treeHash &&
      preState.status !== 'PASSED' &&
      preState.status !== 'IDLE' &&
      preState.status !== 'RESET'
    ) {
      preState.releasedTreeHash = currentTreeHash;
      saveState(statePath, preState);
      emitStopAdapterRelease(
        stdout,
        `HarnessKit circuit breaker paused (stop_hook_active with unchanged files, tree=${currentTreeHash}). Verification paused until repo files change or --reset-breaker is run.`
      );
      stderr.write(
        `[HarnessKit Circuit Breaker] stop_hook_active=true with unchanged workspace (${currentTreeHash}). Staying released until files change.\n`
      );
      return { exitCode: 0, status: 'RELEASED', statePath, repoDir: resolvedRoot };
    }
  }

  for (const cmd of commands) {
    const run = process.platform === 'win32'
      ? await runWindowsCommand(cmd, resolvedRoot, cmdTimeoutMs, maxBufferBytes, env)
      : spawnSync(cmd, {
      cwd: resolvedRoot,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: cmdTimeoutMs,
      maxBuffer: maxBufferBytes,
      env,
    });

    if (run.status === 0 && !run.error) {
      continue;
    }

    const errCode = run.error?.code || null;
    const errMsg = run.error?.message || '';
    const rawStdout = typeof run.stdout === 'string' ? run.stdout : '';
    const rawStderr = typeof run.stderr === 'string' ? run.stderr : '';
    const combinedTail = [rawStdout, rawStderr, errMsg].filter(Boolean).join('\n').slice(-HASH_TAIL_BYTES);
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

    const sig = hashFailure(cmd, combinedTail);
    const treeHash = computeWorkspaceTreeHash(resolvedRoot, { verifyCmd: effectiveVerifyKey });
    const nowIso = new Date().toISOString();
    const state = loadState(statePath, safeTaskId, resolvedSessionId);
    const iterEntry = {
      at: nowIso,
      command: cmd,
      signature: sig,
      treeHash,
      failureKind,
      exitCode: run.status,
      timedOut: isTimeout,
    };

    if (isOverflow || isTimeout) {
      const kind = isOverflow ? 'OUTPUT_OVERFLOW' : 'TIMEOUT';
      state.iterations.push(iterEntry);
      state.iterations = state.iterations.slice(-25);
      state.status = kind;
      state.exitReason = kind;
      state.failureKind = kind;
      state.fingerprint = sig;
      state.treeHash = treeHash;
      state.releasedTreeHash = isStopAdapter ? treeHash : null;
      state.taskId = safeTaskId || null;
      state.sessionId = resolvedSessionId || null;
      state.tripped = true;
      state.trippedReason = kind;
      state.trippedAt = nowIso;
      state.trippedFingerprint = sig;
      state.trippedSignature = sig;
      state.trippedTreeHash = treeHash;
      if (isTimeout) state.timeoutMs = cmdTimeoutMs;
      if (isOverflow) state.maxBufferBytes = maxBufferBytes;
      state.escalationEmitted = isStopAdapter;
      saveState(statePath, state);

      if (!isStopAdapter) {
        stderr.write(
          `[HarnessKit Strict Verifier] ${kind} (status=${kind}, exitReason=${kind}).\nCommand: ${cmd}\n${out}\n`
        );
        return { exitCode: 1, status: kind, failureKind: kind, statePath, repoDir: resolvedRoot };
      }

      const stopMsg = isOverflow
        ? `HarnessKit verification exceeded output buffer limit (${maxBufferBytes} bytes, status: OUTPUT_OVERFLOW). Verification paused until repo files change or --reset-breaker is run.`
        : `HarnessKit verification timed out after ${cmdTimeoutMs}ms (status: TIMEOUT). Verification paused until repo files change or --reset-breaker is run.`;
      emitStopAdapterRelease(stdout, stopMsg);
      stderr.write(
        `[HarnessKit Verifier] ${kind} on "${cmd}". State persisted as ${kind} in ${path.relative(resolvedRoot, statePath)}.\n`
      );
      return { exitCode: 0, status: kind, failureKind: kind, statePath, repoDir: resolvedRoot };
    }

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
          statePath,
          emptyState(safeTaskId, resolvedSessionId, {
            status: 'FAILING',
            failureKind,
            fingerprint: sig,
            treeHash,
            iterations: [iterEntry],
            rearmedAt: nowIso,
            rearmReason,
          })
        );
        stderr.write(
          `[HarnessKit Circuit Breaker] Re-armed (${rearmReason}). Failing closed (exit 2) so new regressions are never silently passed.\n` +
            `Verification failed [${failureKind}] on "${cmd}" (attempt 1/${maxIterations}, sig ${sig}):\n\n${out}\n`
        );
        return { exitCode: 2, status: 'FAILING', failureKind, statePath, repoDir: resolvedRoot };
      }

      if (!isStopAdapter) {
        stderr.write(
          `[HarnessKit Strict Verifier] FAILED_BREAKER_TRIPPED (${state.exitReason || state.trippedReason}, failureKind=${failureKind}, sig=${sig}, tree=${prevTree}).\n` +
            `Strict mode NEVER returns exit 0 on failure. Exiting 1.\nLast failed command: ${cmd}\n${out}\n`
        );
        return { exitCode: 1, status: 'FAILED_BREAKER_TRIPPED', failureKind, statePath, repoDir: resolvedRoot };
      }

      state.releasedTreeHash = treeHash;
      saveState(statePath, state);
      emitStopAdapterRelease(
        stdout,
        `HarnessKit circuit breaker tripped (${state.exitReason || state.trippedReason}). Verification paused until repo files change or --reset-breaker is run.`
      );
      stderr.write(
        `[HarnessKit Circuit Breaker] Staying released for unchanged workspace (${prevTree}, sig=${sig}). Edit repo files or run --reset-breaker to re-arm.\n`
      );
      return { exitCode: 0, status: 'FAILED_BREAKER_TRIPPED', failureKind, statePath, repoDir: resolvedRoot };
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

    if (same >= maxSameError || oscillating || state.iterations.length >= maxIterations) {
      const reason = oscillating
        ? 'oscillating'
        : same >= maxSameError
          ? `stalled ${same}x`
          : `max-iterations ${state.iterations.length}/${maxIterations}`;
      state.status = 'FAILED_BREAKER_TRIPPED';
      state.exitReason = reason;
      state.failureKind = failureKind;
      state.fingerprint = sig;
      state.treeHash = treeHash;
      state.releasedTreeHash = isStopAdapter ? treeHash : null;
      state.taskId = safeTaskId || null;
      state.sessionId = resolvedSessionId || null;
      state.tripped = true;
      state.trippedReason = reason;
      state.trippedAt = nowIso;
      state.trippedFingerprint = sig;
      state.trippedSignature = sig;
      state.trippedTreeHash = treeHash;
      state.escalationEmitted = isStopAdapter;
      saveState(statePath, state);

      if (!isStopAdapter) {
        stderr.write(
          `[HarnessKit Strict Verifier] FAILED_BREAKER_TRIPPED (reason=${reason}, failureKind=${failureKind}, attempts=${state.iterations.length}, sig=${sig}).\n` +
            `Strict CI mode ALWAYS exits non-zero (exit 1) on failure/timeout/breaker trip.\nLast failed command: ${cmd}\n${out}\n`
        );
        return { exitCode: 1, status: 'FAILED_BREAKER_TRIPPED', failureKind, statePath, repoDir: resolvedRoot };
      }

      emitStopAdapterRelease(
        stdout,
        `HarnessKit circuit breaker tripped (${reason}). Verification paused until repo files change or --reset-breaker is run.`
      );
      stderr.write(
        `[HarnessKit Circuit Breaker] Stopping Claude Stop-hook loop to protect token budget (reason=${reason}, failureKind=${failureKind}, attempts=${state.iterations.length}, same=${same}, oscillating=${oscillating}, sig=${sig}).\n` +
          `State persisted as FAILED_BREAKER_TRIPPED in ${path.relative(resolvedRoot, statePath)}.\n` +
          `Verification paused until repo files change or --reset-breaker is run.\nLast failed command: ${cmd}\n${out}\n`
      );
      return { exitCode: 0, status: 'FAILED_BREAKER_TRIPPED', failureKind, statePath, repoDir: resolvedRoot };
    }

    state.status = 'FAILING';
    state.failureKind = failureKind;
    state.fingerprint = sig;
    state.treeHash = treeHash;
    state.taskId = safeTaskId || null;
    state.sessionId = resolvedSessionId || null;
    saveState(statePath, state);
    stderr.write(
      `[HarnessKit Verifier] Verification failed [${failureKind}] on "${cmd}" (attempt ${state.iterations.length}/${maxIterations}, sig ${sig}). Fix the errors below:\n\n${out}\n`
    );
    return {
      exitCode: 2,
      status: 'FAILING',
      failureKind,
      signature: sig,
      attempts: state.iterations.length,
      statePath,
      repoDir: resolvedRoot,
    };
  }

  saveState(
    statePath,
    emptyState(safeTaskId, resolvedSessionId, {
      status: 'PASSED',
      failureKind: null,
      treeHash: computeWorkspaceTreeHash(resolvedRoot, { verifyCmd: effectiveVerifyKey }),
      lastPassedAt: new Date().toISOString(),
    })
  );
  return { exitCode: 0, status: 'PASSED', statePath, repoDir: resolvedRoot };
}
