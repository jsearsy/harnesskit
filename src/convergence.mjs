/**
 * HarnessKit — Loop Convergence Circuit-Breaker & Level 7 Failure-Layer Ledger.
 *
 * Prevents runaway agent loops from burning API credits on identical or oscillating
 * failures, and records structured failure attribution to the exact owning layer:
 *   prompt | context | harness | loop | graph
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFailureRecord, sanitizeFailureText } from './failure-loop.mjs';

export const FAILURE_LAYERS = ['prompt', 'context', 'harness', 'loop', 'graph'];

const TREE_IGNORE_DIRS = new Set([
  '.git',
  '.harness',
  'node_modules',
  'dist',
  'build',
  '.next',
  'target',
  '.godot',
]);

/**
 * Normalize volatile tokens (ANSI colors, durations, timestamps, hex addresses,
 * random /tmp paths, line:col numbers, trailing whitespace) before fingerprinting
 * so identical test failures produce the exact same hash across runs.
 */
export function normalizeFailureOutput(text) {
  return String(text || '')
    // Strip ANSI escape sequences (OSC, CSI/SGR, 2-byte ESC)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    // Strip duration_ms: <num> (e.g. node --test TAP output)
    .replace(/\bduration_ms\s*[:=]\s*\d+(?:\.\d+)?\b/gi, 'duration_ms: <ms>')
    // Strip ISO-8601 timestamps
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<ts>')
    // Strip HH:MM:SS wall-clock times (before :line:col normalization)
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>')
    // Strip timing/duration values (ms, s, sec, secs, seconds, m, min, mins, minutes)
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds|m|min|mins|minutes)\b/gi, '<dur>')
    // Strip hex memory addresses / object pointers
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    // Strip random temp paths under /tmp/
    .replace(/\/tmp\/[A-Za-z0-9._-]+/g, '/tmp/<tmp>')
    // Strip line:col references
    .replace(/:(\d+):(\d+)/g, ':<line>:<col>')
    // Strip trailing whitespace per line and collapse whitespace runs
    .replace(/[ \t]+$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeErrorSignature(text) {
  return normalizeFailureOutput(text).slice(0, 600);
}

export function hashFailure(command, output) {
  const norm = `${String(command || '').trim()}::${normalizeErrorSignature(output)}`;
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Compute a fast, deterministic workspace tree hash excluding `.harness/` and `.git/`
 * so edits by the user or agent reliably re-arm a tripped circuit breaker.
 */
export function computeWorkspaceTreeHash(repoDir, { verifyCmd = '' } = {}) {
  const absDir = path.resolve(repoDir || process.cwd());
  const hash = createHash('sha256');
  const maxBuf = 32 * 1024 * 1024;
  if (verifyCmd) {
    hash.update(`verify_cmd:${verifyCmd}\n`);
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
          maxBuffer: maxBuf,
        }).trim();
      } catch {
        // unborn HEAD
      }
      hash.update(`head:${head}\n`);

      const status = execFileSync('git', ['status', '--porcelain=v1', '-uall'], {
        cwd: absDir,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: maxBuf,
      });
      const lines = status
        .split(/\r?\n/)
        .filter((l) => l.length > 3)
        .filter((l) => {
          const rel = l.slice(3).replace(/^"|"$/g, '');
          return !rel.startsWith('.harness/') && rel !== '.harness';
        })
        .sort();

      for (const line of lines) {
        const rel = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
        hash.update(`st:${line}\n`);
        const full = path.join(absDir, rel);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            if (st.size <= 262144) {
              hash.update(fs.readFileSync(full));
            } else {
              hash.update(`size:${st.size}:mtime:${Math.trunc(st.mtimeMs)}`);
            }
          }
        } catch {
          hash.update('deleted');
        }
        hash.update('\n');
      }
      return hash.digest('hex').slice(0, 16);
    } catch {
      // Fall through to filesystem walk if git command fails
    }
  }

  // Non-git fallback: walk files excluding .harness/, .git/, node_modules/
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
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        files.push(full);
      }
    }
  }

  walk(absDir);
  for (const full of files) {
    const rel = path.relative(absDir, full);
    hash.update(`f:${rel}:`);
    try {
      const st = fs.statSync(full);
      if (st.size <= 262144) {
        hash.update(fs.readFileSync(full));
      } else {
        hash.update(`size:${st.size}:mtime:${Math.trunc(st.mtimeMs)}`);
      }
    } catch {
      hash.update('unreadable');
    }
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 16);
}

export function sanitizeTaskId(taskId) {
  return String(taskId || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function resolveLoopStatePath(repoDir, taskId = null) {
  const harnessDir = path.join(path.resolve(repoDir || process.cwd()), '.harness');
  const safeId = sanitizeTaskId(taskId);
  return safeId
    ? path.join(harnessDir, `loop-state.${safeId}.json`)
    : path.join(harnessDir, '.loop-state.json');
}

function emptyState(extra = {}) {
  return {
    status: 'IDLE',
    exitReason: null,
    fingerprint: null,
    treeHash: null,
    taskId: null,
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

/**
 * Explicitly reset and re-arm the verification loop circuit breaker.
 */
export function resetLoopBreaker(repoDir, { taskId = null, nowIso = new Date().toISOString() } = {}) {
  const safeId = sanitizeTaskId(taskId);
  const statePath = resolveLoopStatePath(repoDir, safeId);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const next = emptyState({ status: 'RESET', resetAt: nowIso, taskId: safeId || null });
  fs.writeFileSync(statePath, JSON.stringify(next, null, 2) + '\n');
  return {
    status: 'reset',
    shouldContinue: false,
    circuitBreakerTripped: false,
    exitCode: 0,
    taskId: safeId || null,
    statePath,
    message: 'Circuit breaker reset and re-armed.',
  };
}

/**
 * Record one verification loop iteration and evaluate convergence vs oscillation.
 *
 * Modes:
 *   - Strict CI mode (`strict: true` or `mode: 'strict'`):
 *       ALWAYS returns non-zero (exitCode 2 on failing attempt, exitCode 1 on tripped breaker).
 *       NEVER tricks CI runners with exit 0 on failure.
 *   - Claude Stop-hook adapter mode (default for programmatic API / `--claude-stop-adapter`):
 *       First trip persists `{ status: "FAILED_BREAKER_TRIPPED", exitReason, fingerprint, treeHash }`
 *       and emits a SINGLE escalation release (exitCode: 0, escalationEmitted: true) bound to
 *       (trippedFingerprint, trippedTreeHash). Subsequent failures, edits, or repeat runs fail closed (exit 2).
 */
export function recordLoopIteration(
  repoDir,
  {
    command = 'verify',
    exitCode = 0,
    output = '',
    maxIterations = 8,
    maxSameError = 3,
    logFailure = null,
    treeHash = null,
    taskId = null,
    strict = false,
    mode = null,
    resetBreaker = false,
    nowIso = new Date().toISOString(),
  } = {}
) {
  const safeId = sanitizeTaskId(taskId || process.env.HARNESS_TASK_ID || '');
  const isStrict = Boolean(strict || mode === 'strict');

  if (resetBreaker) {
    return resetLoopBreaker(repoDir, { taskId: safeId, nowIso });
  }

  const harnessDir = path.join(path.resolve(repoDir), '.harness');
  const hadHarnessDir = fs.existsSync(harnessDir);
  fs.mkdirSync(harnessDir, { recursive: true });
  const statePath = resolveLoopStatePath(repoDir, safeId);

  let state = emptyState({ taskId: safeId || null });
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      state = {
        ...emptyState({ taskId: safeId || null }),
        ...(parsed && typeof parsed === 'object' ? parsed : {}),
        iterations: Array.isArray(parsed?.iterations) ? parsed.iterations : [],
      };
    } catch {
      state = emptyState({ taskId: safeId || null });
    }
  }

  if (Number(exitCode) === 0) {
    const reset = {
      status: 'passed',
      shouldContinue: false,
      circuitBreakerTripped: false,
      exitCode: 0,
      taskId: safeId || null,
      statePath,
      totalIterations: state.iterations.length + 1,
      message: 'Verification passed — resetting loop circuit-breaker state.',
    };
    fs.writeFileSync(
      statePath,
      JSON.stringify(emptyState({ status: 'PASSED', lastPassedAt: nowIso, taskId: safeId || null }), null, 2) + '\n'
    );
    return reset;
  }

  const sig = hashFailure(command, output);
  const currentTreeHash = treeHash !== null ? String(treeHash) : computeWorkspaceTreeHash(repoDir);
  const iterationEntry = {
    at: nowIso,
    command,
    exitCode: Number(exitCode),
    signature: sig,
    treeHash: currentTreeHash,
    excerpt: normalizeErrorSignature(output).slice(0, 180),
  };

  // Handle invocations while a previous circuit-breaker trip is still recorded
  if (state.tripped) {
    const prevSig = state.trippedFingerprint || state.trippedSignature || state.fingerprint;
    const sameFailure = Boolean(prevSig) && sig === prevSig;
    const sameTree = Boolean(state.trippedTreeHash) && currentTreeHash === state.trippedTreeHash;

    if (!sameFailure || !sameTree) {
      const rearmReason =
        !sameFailure && !sameTree
          ? 'new_failure_and_workspace_changed'
          : !sameFailure
            ? 'new_failure_signature'
            : 'workspace_changed';
      const rearmedState = emptyState({
        status: 'FAILING',
        fingerprint: sig,
        treeHash: currentTreeHash,
        taskId: safeId || null,
        iterations: [iterationEntry],
        rearmedAt: nowIso,
        rearmReason,
      });
      fs.writeFileSync(statePath, JSON.stringify(rearmedState, null, 2) + '\n');
      return {
        status: 'converging',
        shouldContinue: true,
        circuitBreakerTripped: false,
        breakerRearmed: true,
        rearmReason,
        exitCode: 2,
        signature: sig,
        fingerprint: sig,
        treeHash: currentTreeHash,
        taskId: safeId || null,
        statePath,
        consecutiveSame: 1,
        totalIterations: 1,
        remainingIterations: Math.max(0, maxIterations - 1),
        message: `Circuit breaker re-armed (${rearmReason}) — failing closed (exit 2) for attempt 1/${maxIterations} (signature ${sig}).`,
      };
    }

    // Same stuck failure + unchanged workspace
    if (isStrict || state.escalationEmitted) {
      return {
        status: 'tripped_fail_closed',
        stateStatus: 'FAILED_BREAKER_TRIPPED',
        shouldContinue: false,
        circuitBreakerTripped: true,
        escalationEmitted: Boolean(state.escalationEmitted),
        escalationAlreadyEmitted: Boolean(state.escalationEmitted),
        exitCode: isStrict ? 1 : 2,
        signature: sig,
        fingerprint: prevSig,
        trippedFingerprint: prevSig,
        trippedTreeHash: state.trippedTreeHash,
        treeHash: state.trippedTreeHash,
        taskId: safeId || null,
        statePath,
        totalIterations: state.iterations.length,
        message: isStrict
          ? `Strict verifier: circuit breaker remains FAILED_BREAKER_TRIPPED for signature (${sig}) on unchanged workspace (${state.trippedTreeHash}). Returning exit 1.`
          : `Circuit breaker already emitted its single escalation for signature (${sig}) on unchanged workspace (${state.trippedTreeHash}). Failing closed (exit 2) — edit code to fix or run with --reset-breaker to clear.`,
      };
    }

    // Tripped state loaded without escalation emitted yet (Claude stop-adapter mode only): emit once
    state.status = 'FAILED_BREAKER_TRIPPED';
    state.fingerprint = prevSig;
    state.treeHash = state.trippedTreeHash;
    state.escalationEmitted = true;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
    return {
      status: state.trippedReason || 'stalled',
      stateStatus: 'FAILED_BREAKER_TRIPPED',
      shouldContinue: false,
      circuitBreakerTripped: true,
      escalationEmitted: true,
      exitCode: 0,
      signature: sig,
      fingerprint: prevSig,
      trippedFingerprint: prevSig,
      trippedTreeHash: state.trippedTreeHash,
      treeHash: state.trippedTreeHash,
      taskId: safeId || null,
      statePath,
      totalIterations: state.iterations.length,
      message: `Circuit breaker tripped (single escalation emitted for signature ${sig}). Edit code or run with --reset-breaker to re-arm.`,
    };
  }

  state.iterations.push(iterationEntry);

  // Keep bounded rolling window of last 25 iterations
  if (state.iterations.length > 25) {
    state.iterations = state.iterations.slice(-25);
  }

  const total = state.iterations.length;
  const sigs = state.iterations.map((it) => it.signature);

  // Count consecutive identical signatures from the end
  let consecutiveSame = 0;
  for (let i = sigs.length - 1; i >= 0; i--) {
    if (sigs[i] === sig) consecutiveSame += 1;
    else break;
  }

  // Detect A -> B -> A -> B oscillation
  const oscillating =
    sigs.length >= 4 &&
    sigs[sigs.length - 1] === sigs[sigs.length - 3] &&
    sigs[sigs.length - 2] === sigs[sigs.length - 4] &&
    sigs[sigs.length - 1] !== sigs[sigs.length - 2];

  const shouldLogFailure = logFailure === true || (logFailure !== false && hadHarnessDir);

  function autoLogBreaker(reason) {
    if (!shouldLogFailure) return null;
    try {
      const safeCmd = sanitizeFailureText(String(command || 'verify')).slice(0, 120);
      const safeExcerpt = sanitizeFailureText(normalizeErrorSignature(output)).slice(0, 200);
      const logged = appendFailureRecord(repoDir, {
        ts: nowIso,
        category: 'loop-breaker',
        layer: 'loop',
        issue: `Verify loop circuit-breaker tripped (${reason}) on "${safeCmd}" (attempts=${total}, sig=${sig}): ${safeExcerpt}`,
        fix: '',
        status: 'open',
        promotedRuleId: null,
      });
      return logged.record.id;
    } catch {
      return null;
    }
  }

  function tripBreaker(status, reason, detailMsg) {
    state.status = 'FAILED_BREAKER_TRIPPED';
    state.exitReason = reason;
    state.fingerprint = sig;
    state.treeHash = currentTreeHash;
    state.taskId = safeId || null;
    state.tripped = true;
    state.trippedReason = status;
    state.trippedAt = nowIso;
    state.trippedFingerprint = sig;
    state.trippedSignature = sig;
    state.trippedTreeHash = currentTreeHash;
    state.escalationEmitted = !isStrict;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
    const failureRecordId = autoLogBreaker(reason);
    return {
      status,
      stateStatus: 'FAILED_BREAKER_TRIPPED',
      exitReason: reason,
      shouldContinue: false,
      circuitBreakerTripped: true,
      escalationEmitted: !isStrict,
      exitCode: isStrict ? 1 : 0,
      signature: sig,
      fingerprint: sig,
      trippedFingerprint: sig,
      trippedTreeHash: currentTreeHash,
      treeHash: currentTreeHash,
      taskId: safeId || null,
      statePath,
      consecutiveSame,
      totalIterations: total,
      ...(failureRecordId ? { failureRecordId } : {}),
      message: detailMsg,
    };
  }

  if (consecutiveSame >= maxSameError) {
    return tripBreaker(
      'stalled',
      `stalled ${consecutiveSame}x`,
      isStrict
        ? `Strict verifier circuit breaker tripped (FAILED_BREAKER_TRIPPED): identical error signature (${sig}) repeated ${consecutiveSame}x in a row. Exiting 1.`
        : `Circuit breaker tripped: identical error signature (${sig}) repeated ${consecutiveSame}x in a row. Emitting single escalation (exit 0); later failures or edits will re-arm and fail closed (exit 2). Use --reset-breaker to clear manually.`
    );
  }

  if (oscillating) {
    return tripBreaker(
      'oscillating',
      'oscillating A->B->A->B',
      isStrict
        ? `Strict verifier circuit breaker tripped (FAILED_BREAKER_TRIPPED): A->B->A->B oscillation detected across last 4 iterations. Exiting 1.`
        : `Circuit breaker tripped: A->B->A->B oscillation detected across last 4 iterations. Emitting single escalation (exit 0); later failures or edits will re-arm and fail closed (exit 2). Use --reset-breaker to clear manually.`
    );
  }

  if (total >= maxIterations) {
    return tripBreaker(
      'budget_exhausted',
      `budget_exhausted ${total}/${maxIterations}`,
      isStrict
        ? `Strict verifier circuit breaker tripped (FAILED_BREAKER_TRIPPED): reached maxIterations cap (${maxIterations}). Exiting 1.`
        : `Circuit breaker tripped: reached maxIterations cap (${maxIterations}). Emitting single escalation (exit 0); later failures or edits will re-arm and fail closed (exit 2). Use --reset-breaker to clear manually.`
    );
  }

  state.status = 'FAILING';
  state.fingerprint = sig;
  state.treeHash = currentTreeHash;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

  return {
    status: 'converging',
    stateStatus: 'FAILING',
    shouldContinue: true,
    circuitBreakerTripped: false,
    exitCode: 2,
    signature: sig,
    fingerprint: sig,
    treeHash: currentTreeHash,
    taskId: safeId || null,
    statePath,
    consecutiveSame,
    totalIterations: total,
    remainingIterations: maxIterations - total,
    message: `Verification failed (attempt ${total}/${maxIterations}, signature ${sig}). Continue loop with fresh error feedback.`,
  };
}

/**
 * Append a Level 7 failure attribution record and summarize recurring layers.
 */
export function logFailureAttribution(
  repoDir,
  {
    layer,
    symptom,
    rootCause = '',
    fixArtifact = '',
    taskId = '',
    nowIso = new Date().toISOString(),
  }
) {
  if (!FAILURE_LAYERS.includes(layer)) {
    throw new Error(`Invalid layer "${layer}". Expected one of: ${FAILURE_LAYERS.join(', ')}`);
  }
  if (!symptom || !String(symptom).trim()) {
    throw new Error('symptom is required');
  }

  const harnessDir = path.join(path.resolve(repoDir), '.harness');
  fs.mkdirSync(harnessDir, { recursive: true });
  const logPath = path.join(harnessDir, 'failure-log.jsonl');

  const entry = {
    at: nowIso,
    layer,
    taskId: String(taskId || '').slice(0, 80),
    symptom: String(symptom).trim().slice(0, 300),
    rootCause: String(rootCause || '').trim().slice(0, 400),
    fixArtifact: String(fixArtifact || '').trim().slice(0, 200),
  };

  fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8');

  // Summarize distribution across layers
  const counts = Object.fromEntries(FAILURE_LAYERS.map((l) => [l, 0]));
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed.layer in counts) counts[parsed.layer] += 1;
    } catch {
      // ignore malformed historical line
    }
  }

  return { logPath, entry, totalLogged: lines.length, layerCounts: counts };
}
