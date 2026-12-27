/**
 * HarnessKit — Coordinator Handoff Write-Request Applier (`harnesskit handoff apply`).
 *
 * Solves Failure Mode #5 (Read-Only CFO/CCO subagents lacking Bash write-back):
 * Parses one or more structured `HANDOFF_WRITE_REQUEST` JSON objects from a file,
 * inline `--json`, or stdin (`-`), verifies the target department exists under
 * `.harness/subharnesses/<dept>/`, enforces the exact Tier-3 & Secret Firewall from
 * `src/timeline.mjs`, and atomically appends validated records to
 * `.harness/subharnesses/<dept>/memory.jsonl`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectSecretViolations } from './timeline.mjs';
import { VALID_OUTCOMES } from './subharness.mjs';

const DEPT_NAME_REGEX = /^[a-z0-9][a-z0-9-]*$/;
const ISO_TS_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function looksLikeHandoffObject(obj) {
  if (!isPlainObject(obj)) return false;
  if (obj.type === 'HANDOFF_WRITE_REQUEST') return true;
  if (typeof obj.department === 'string' && (obj.task !== undefined || isPlainObject(obj.memoryEntry))) {
    return true;
  }
  return false;
}

/**
 * Parses one or more `HANDOFF_WRITE_REQUEST` objects from:
 *   - a single JSON object `{ ... }`
 *   - a JSON array `[ { ... }, ... ]`
 *   - newline-delimited JSONL objects
 *   - Markdown/text containing fenced ```json ... ``` blocks
 */
export function parseHandoffPayload(input) {
  if (Array.isArray(input)) {
    return input;
  }
  if (isPlainObject(input)) {
    return [input];
  }
  if (typeof input !== 'string') {
    throw new Error('HANDOFF_WRITE_REQUEST input must be a JSON string, object, or array.');
  }

  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Empty HANDOFF_WRITE_REQUEST input.');
  }

  // 1. Direct JSON object or array
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (isPlainObject(parsed)) return [parsed];
    throw new Error('Top-level JSON must be an object or array of HANDOFF_WRITE_REQUEST objects.');
  } catch (directErr) {
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      throw new Error(`Invalid HANDOFF_WRITE_REQUEST JSON array: ${directErr.message}`);
    }
  }

  // 2. JSONL (one JSON object per non-empty line)
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    const jsonlItems = [];
    let allLinesValid = true;
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (!isPlainObject(parsed)) {
          allLinesValid = false;
          break;
        }
        jsonlItems.push(parsed);
      } catch {
        allLinesValid = false;
        break;
      }
    }
    if (allLinesValid && jsonlItems.length > 0) {
      return jsonlItems;
    }
  }

  // 3. Fenced ```json ... ``` blocks inside a read-only agent's markdown report
  const fencedRegex = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  const extracted = [];
  let match;
  while ((match = fencedRegex.exec(trimmed)) !== null) {
    const block = match[1].trim();
    if (!block) continue;
    try {
      const parsed = JSON.parse(block);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (looksLikeHandoffObject(item)) extracted.push(item);
        }
      } else if (looksLikeHandoffObject(parsed)) {
        extracted.push(parsed);
      }
    } catch {
      // Ignore non-JSON fenced code blocks in markdown prose
    }
  }
  if (extracted.length > 0) {
    return extracted;
  }

  throw new Error(
    'Failed to parse HANDOFF_WRITE_REQUEST JSON: expected a JSON object, JSON array, JSONL, or fenced ```json``` block.'
  );
}

/**
 * Validates a single `HANDOFF_WRITE_REQUEST` object (supporting both flat shape and
 * nested `memoryEntry` shape emitted by read-only `.claude/agents/<dept>.md`).
 */
export function validateHandoffRequest(rawItem, { repoDir, index = null } = {}) {
  const errors = [];
  const prefix = index !== null ? `Request #${index + 1}: ` : '';

  if (!isPlainObject(rawItem)) {
    return {
      valid: false,
      errors: [`${prefix}HANDOFF_WRITE_REQUEST must be a JSON object`],
      secretViolations: [],
      record: null,
      department: null,
    };
  }

  // Support both flat schema and nested `memoryEntry` schema from native agents
  const nested = isPlainObject(rawItem.memoryEntry) ? rawItem.memoryEntry : {};
  const rawDept = rawItem.department ?? nested.department;
  const rawTask = rawItem.task ?? nested.task;
  const rawOutcome = rawItem.outcome ?? nested.outcome;
  const rawMetricDelta = rawItem.metricDelta ?? nested.metricDelta ?? '';
  const rawLesson = rawItem.lesson ?? nested.lesson ?? '';
  const rawNextRule = rawItem.nextRule ?? nested.nextRule ?? '';
  const rawAgentId = rawItem.agentId ?? nested.agentId ?? '';
  const rawDelegatedBy = rawItem.delegatedBy ?? nested.delegatedBy ?? '';
  const rawTimestamp = rawItem.timestamp ?? nested.timestamp ?? null;

  // Validate department format & existence under .harness/subharnesses/<dept>/
  const dept = typeof rawDept === 'string' ? rawDept.trim().toLowerCase() : '';
  if (!dept || !DEPT_NAME_REGEX.test(dept)) {
    errors.push(
      `${prefix}Invalid or missing department "${rawDept}" (must be lowercase alphanumeric/hyphen slug)`
    );
  } else if (repoDir) {
    const absRepo = path.resolve(repoDir);
    const deptDir = path.join(absRepo, '.harness', 'subharnesses', dept);
    if (!fs.existsSync(deptDir) || !fs.statSync(deptDir).isDirectory()) {
      errors.push(
        `${prefix}Unknown department "${dept}": directory .harness/subharnesses/${dept}/ does not exist`
      );
    }
  }

  // Validate task
  const task = typeof rawTask === 'string' ? rawTask.trim() : '';
  if (!task) {
    errors.push(`${prefix}Field "task" must be a non-empty string`);
  }

  // Validate outcome
  const outcome = typeof rawOutcome === 'string' ? rawOutcome.trim().toLowerCase() : '';
  if (!VALID_OUTCOMES.includes(outcome)) {
    errors.push(
      `${prefix}Invalid outcome "${rawOutcome}" (allowed: ${VALID_OUTCOMES.join(', ')})`
    );
  }

  // Validate optional timestamp
  let timestamp = new Date().toISOString();
  if (rawTimestamp !== null && rawTimestamp !== undefined && String(rawTimestamp).trim() !== '') {
    const tsStr = String(rawTimestamp).trim();
    if (!ISO_TS_REGEX.test(tsStr) || Number.isNaN(Date.parse(tsStr))) {
      errors.push(`${prefix}Invalid ISO-8601 timestamp "${rawTimestamp}"`);
    } else {
      timestamp = tsStr;
    }
  }

  const record = {
    timestamp,
    department: dept,
    task,
    outcome,
    metricDelta: String(rawMetricDelta ?? '').trim(),
    lesson: String(rawLesson ?? '').trim(),
    nextRule: String(rawNextRule ?? '').trim(),
  };

  const agentId = String(rawAgentId ?? '').trim();
  const delegatedBy = String(rawDelegatedBy ?? '').trim();
  if (agentId) record.agentId = agentId;
  if (delegatedBy) record.delegatedBy = delegatedBy;

  // Enforce exact same Tier-3 & Secret Firewall from src/timeline.mjs
  const rawViolations = detectSecretViolations(rawItem);
  const recordViolations = detectSecretViolations(record);
  const seenKey = new Set();
  const secretViolations = [];
  for (const v of [...rawViolations, ...recordViolations]) {
    const key = `${v.rule}:${v.field}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      secretViolations.push(v);
      errors.push(`${prefix}SECRET/TIER-3 VIOLATION [${v.rule}]: ${v.message}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    secretViolations,
    record,
    department: dept,
  };
}

/**
 * Parses, atomically validates (all-or-nothing), and appends one or more
 * `HANDOFF_WRITE_REQUEST` entries to `.harness/subharnesses/<dept>/memory.jsonl`.
 */
export function applyHandoffRequests(repoDir, input, { dryRun = false } = {}) {
  const absRepo = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absRepo) || !fs.statSync(absRepo).isDirectory()) {
    throw new Error(`Directory not found: ${absRepo}`);
  }

  const items = parseHandoffPayload(input);
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('No HANDOFF_WRITE_REQUEST entries found in input.');
  }

  const validated = [];
  const allErrors = [];
  const allSecretViolations = [];

  for (let i = 0; i < items.length; i++) {
    const res = validateHandoffRequest(items[i], { repoDir: absRepo, index: i });
    if (!res.valid) {
      allErrors.push(...res.errors);
      allSecretViolations.push(...res.secretViolations);
    } else {
      validated.push(res);
    }
  }

  // Atomic rejection: write ZERO records if any request fails validation or secret firewall
  if (allErrors.length > 0) {
    throw new Error(`Handoff apply rejected:\n  - ${allErrors.join('\n  - ')}`);
  }

  const appliedRecords = [];
  for (const item of validated) {
    const dept = item.department;
    const relMemoryPath = `.harness/subharnesses/${dept}/memory.jsonl`;
    const absMemoryPath = path.join(absRepo, '.harness', 'subharnesses', dept, 'memory.jsonl');

    if (!dryRun) {
      let leadingNewline = '';
      if (fs.existsSync(absMemoryPath)) {
        const existingRaw = fs.readFileSync(absMemoryPath, 'utf8');
        if (existingRaw.length > 0 && !existingRaw.endsWith('\n')) {
          leadingNewline = '\n';
        }
      }
      fs.appendFileSync(absMemoryPath, `${leadingNewline}${JSON.stringify(item.record)}\n`, 'utf8');
    }

    let totalOutcomes = 1;
    let executedTasks = item.record.task === 'subharness-init' ? 0 : 1;
    if (fs.existsSync(absMemoryPath)) {
      const existingLines = fs
        .readFileSync(absMemoryPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const parsedRecords = [];
      for (const line of existingLines) {
        try {
          parsedRecords.push(JSON.parse(line));
        } catch {
          // Preserve existing line tolerance
        }
      }
      if (dryRun) {
        parsedRecords.push(item.record);
      }
      totalOutcomes = parsedRecords.length;
      executedTasks = parsedRecords.filter((r) => r.task !== 'subharness-init').length;
    }

    appliedRecords.push({
      department: dept,
      memoryPath: relMemoryPath,
      recorded: item.record,
      totalOutcomes,
      executedTasks,
    });
  }

  return {
    applied: !dryRun,
    dryRun,
    repoDir: absRepo,
    appliedCount: appliedRecords.length,
    departments: [...new Set(appliedRecords.map((r) => r.department))],
    records: appliedRecords,
  };
}
