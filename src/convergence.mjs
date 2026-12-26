/**
 * HarnessKit — Loop Convergence Circuit-Breaker & Level 7 Failure-Layer Ledger.
 *
 * Prevents runaway agent loops from burning API credits on identical or oscillating
 * failures, and records structured failure attribution to the exact owning layer:
 *   prompt | context | harness | loop | graph
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const FAILURE_LAYERS = ['prompt', 'context', 'harness', 'loop', 'graph'];

function normalizeErrorSignature(text) {
  return String(text || '')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.Z+-]+\b/g, '<ts>')
    .replace(/\b\d+\s*ms\b/g, '<ms>')
    .replace(/:(\d+):(\d+)/g, ':<line>:<col>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

export function hashFailure(command, output) {
  const norm = `${String(command || '').trim()}::${normalizeErrorSignature(output)}`;
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Record one verification loop iteration and evaluate convergence vs oscillation.
 */
export function recordLoopIteration(
  repoDir,
  {
    command = 'verify',
    exitCode = 0,
    output = '',
    maxIterations = 8,
    maxSameError = 3,
    nowIso = new Date().toISOString(),
  } = {}
) {
  const harnessDir = path.join(path.resolve(repoDir), '.harness');
  fs.mkdirSync(harnessDir, { recursive: true });
  const statePath = path.join(harnessDir, '.loop-state.json');

  let state = { iterations: [] };
  if (fs.existsSync(statePath)) {
    try {
      state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (!Array.isArray(state.iterations)) state.iterations = [];
    } catch {
      state = { iterations: [] };
    }
  }

  if (Number(exitCode) === 0) {
    const reset = {
      status: 'passed',
      shouldContinue: false,
      exitCode: 0,
      totalIterations: state.iterations.length + 1,
      message: 'Verification passed — resetting loop circuit-breaker state.',
    };
    fs.writeFileSync(statePath, JSON.stringify({ iterations: [], lastPassedAt: nowIso }, null, 2) + '\n');
    return reset;
  }

  const sig = hashFailure(command, output);
  state.iterations.push({
    at: nowIso,
    command,
    exitCode: Number(exitCode),
    signature: sig,
    excerpt: normalizeErrorSignature(output).slice(0, 180),
  });

  // Keep bounded rolling window of last 25 iterations
  if (state.iterations.length > 25) {
    state.iterations = state.iterations.slice(-25);
  }
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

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

  if (consecutiveSame >= maxSameError) {
    return {
      status: 'stalled',
      shouldContinue: false,
      circuitBreakerTripped: true,
      signature: sig,
      consecutiveSame,
      totalIterations: total,
      message: `Circuit breaker tripped: identical error signature (${sig}) repeated ${consecutiveSame}x in a row. Stop retrying and escalate or fix the underlying harness/spec.`,
    };
  }

  if (oscillating) {
    return {
      status: 'oscillating',
      shouldContinue: false,
      circuitBreakerTripped: true,
      signature: sig,
      totalIterations: total,
      message: `Circuit breaker tripped: A->B->A->B oscillation detected across last 4 iterations. Stop loop to prevent runaway token burn.`,
    };
  }

  if (total >= maxIterations) {
    return {
      status: 'budget_exhausted',
      shouldContinue: false,
      circuitBreakerTripped: true,
      signature: sig,
      totalIterations: total,
      message: `Circuit breaker tripped: reached maxIterations cap (${maxIterations}). Escalate to human review.`,
    };
  }

  return {
    status: 'converging',
    shouldContinue: true,
    circuitBreakerTripped: false,
    signature: sig,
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
