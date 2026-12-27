/**
 * HarnessKit — Closed Failure-Log -> Deterministic Rule Promotion Loop.
 *
 * Manages `.harness/failure-log.jsonl` with:
 *   - Secret Firewall enforcement (reuses timeline.mjs detectSecretViolations)
 *   - Backward-compatible auditing across legacy {timestamp, layer, issue, fix}
 *     and v2 {id, ts, category, issue, fix, status, promotedRuleId, layer} records
 *   - Atomic in-place promotion of `open` failures to `promoted` with `promotedRuleId`
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectSecretViolations } from './timeline.mjs';

export const FAILURE_LOG_REL_PATH = '.harness/failure-log.jsonl';
export const VALID_FAILURE_STATUSES = ['open', 'promoted', 'wontfix'];
export const VALID_FAILURE_LAYERS = [
  'prompt',
  'context',
  'harness',
  'loop',
  'graph',
  'tooling',
  'compliance',
  'orchestration',
  'ux',
  'security',
  'product',
];

const FAILURE_ID_REGEX = /^fail-(\d{3,})$/;

const REDACTION_PATTERNS = [
  { regex: /(?:^|[\s"'`/\\(=:,;])\.env(?:\.[A-Za-z0-9_.-]+)?(?=$|[\s"'`/\\):,;])/gi, replacement: ' [REDACTED_ENV_FILE]' },
  { regex: /operator\.local\.json/gi, replacement: '[REDACTED_LOCAL_CONFIG]' },
  { regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_-]*/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]+/g, replacement: '[REDACTED_GH_PAT]' },
  { regex: /\bapify_api_[A-Za-z0-9_-]*/gi, replacement: '[REDACTED_APIFY_TOKEN]' },
  { regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]*/gi, replacement: '[REDACTED_STRIPE_KEY]' },
  { regex: /\bATATT[A-Za-z0-9_=-]*/g, replacement: '[REDACTED_ATLASSIAN_TOKEN]' },
  { regex: /\bBearer\s+\S+/gi, replacement: '[REDACTED_BEARER_AUTH]' },
  { regex: /\bsk-(?:ant|proj)-[A-Za-z0-9_-]+/gi, replacement: '[REDACTED_AI_KEY]' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]+/g, replacement: '[REDACTED_SLACK_TOKEN]' },
  { regex: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----[\s\S]*?(?:-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----|$)/g, replacement: '[REDACTED_PRIVATE_KEY]' },
  { regex: /\b(?:APIFY_TOKEN|FORGE_API_TOKEN|GITHUB_TOKEN|STRIPE_SECRET_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|PRIVATE_KEY|SECRET_KEY|API_KEY)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/gi, replacement: '[REDACTED_CREDENTIAL]' },
];

export function sanitizeFailureText(text) {
  let out = String(text || '');
  for (const { regex, replacement } of REDACTION_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

function readRawLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

function computeNextFailureId(rawLines) {
  let maxNum = 0;
  let validCount = 0;
  for (const line of rawLines) {
    try {
      const obj = JSON.parse(line);
      validCount += 1;
      if (typeof obj.id === 'string') {
        const m = obj.id.match(FAILURE_ID_REGEX);
        if (m) {
          const num = Number.parseInt(m[1], 10);
          if (num > maxNum) maxNum = num;
        }
      }
    } catch {
      // ignore malformed lines when computing monotonic sequence
    }
  }
  const next = Math.max(maxNum, validCount) + 1;
  return `fail-${String(next).padStart(3, '0')}`;
}

function assertNoSecrets(value, contextLabel = 'failure-log record') {
  const violations = [
    ...detectSecretViolations(value),
    ...(typeof value === 'string' ? [] : detectSecretViolations(JSON.stringify(value))),
  ];
  if (violations.length > 0) {
    const unique = [...new Set(violations.map((v) => `${v.rule}: ${v.message}`))];
    throw new Error(`Secret Firewall rejected ${contextLabel}: ${unique.join('; ')}`);
  }
}

/**
 * Append a structured, secret-firewalled failure record to `.harness/failure-log.jsonl`.
 */
export function appendFailureRecord(repoDir, entry = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('entry object is required');
  }

  const absRepo = path.resolve(repoDir);
  const filePath = path.join(absRepo, FAILURE_LOG_REL_PATH);
  const rawLines = readRawLines(filePath);

  const issue = String(entry.issue ?? entry.symptom ?? '').trim();
  if (!issue) {
    throw new Error('issue is required for failure-log record');
  }

  const layer = String(entry.layer || 'harness').trim();
  if (!VALID_FAILURE_LAYERS.includes(layer)) {
    throw new Error(`Invalid layer "${layer}". Expected one of: ${VALID_FAILURE_LAYERS.join(', ')}`);
  }

  const category = String(entry.category || layer).trim();
  if (!category) {
    throw new Error('category must be a non-empty string');
  }

  const fix = String(entry.fix ?? entry.fixArtifact ?? '').trim();
  const promotedRuleId =
    entry.promotedRuleId !== undefined && entry.promotedRuleId !== null && String(entry.promotedRuleId).trim() !== ''
      ? String(entry.promotedRuleId).trim()
      : null;

  const status = entry.status
    ? String(entry.status).trim()
    : promotedRuleId
      ? 'promoted'
      : 'open';

  if (!VALID_FAILURE_STATUSES.includes(status)) {
    throw new Error(`Invalid status "${status}". Expected one of: ${VALID_FAILURE_STATUSES.join(', ')}`);
  }
  if (status === 'promoted' && !promotedRuleId) {
    throw new Error('status="promoted" requires a non-empty promotedRuleId');
  }

  const ts = String(entry.ts || entry.timestamp || new Date().toISOString()).trim();
  if (Number.isNaN(Date.parse(ts))) {
    throw new Error(`Invalid ISO timestamp "${ts}"`);
  }

  let id = entry.id ? String(entry.id).trim() : computeNextFailureId(rawLines);
  if (!id) {
    throw new Error('id must be a non-empty string');
  }

  // Prevent duplicate IDs
  for (const line of rawLines) {
    try {
      const existing = JSON.parse(line);
      if (existing && existing.id === id) {
        throw new Error(`Duplicate failure record id "${id}" already exists in ${FAILURE_LOG_REL_PATH}`);
      }
    } catch (err) {
      if (err && String(err.message || '').startsWith('Duplicate failure record id')) throw err;
    }
  }

  const record = {
    id,
    ts,
    category: category.slice(0, 80),
    layer,
    issue: issue.slice(0, 500),
    fix: fix.slice(0, 600),
    status,
    promotedRuleId,
  };

  assertNoSecrets(record, `failure-log record ${id}`);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');

  return {
    filePath,
    relPath: FAILURE_LOG_REL_PATH,
    record,
    total: rawLines.length + 1,
  };
}

/**
 * Audit `.harness/failure-log.jsonl` for schema health, promotion status,
 * missing fixes, and Secret Firewall violations.
 */
export function auditFailureLog(repoDir, { strict = false } = {}) {
  const absRepo = path.resolve(repoDir);
  const filePath = path.join(absRepo, FAILURE_LOG_REL_PATH);
  const exists = fs.existsSync(filePath);

  const report = {
    ok: true,
    strict: Boolean(strict),
    exists,
    filePath,
    relPath: FAILURE_LOG_REL_PATH,
    total: 0,
    promoted: 0,
    open: 0,
    wontfix: 0,
    legacyCount: 0,
    missingFix: [],
    secretViolations: [],
    parseErrors: [],
    byLayer: {},
    byCategory: {},
    byStatus: { open: 0, promoted: 0, wontfix: 0 },
  };

  if (!exists) {
    return report;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    if (!rawLine.trim()) continue;
    const lineNo = idx + 1;

    const lineSecrets = detectSecretViolations(rawLine);

    let obj;
    try {
      obj = JSON.parse(rawLine);
    } catch (err) {
      report.parseErrors.push({ line: lineNo, error: err?.message || String(err) });
      for (const sv of lineSecrets) {
        report.secretViolations.push({
          line: lineNo,
          id: `line-${lineNo}`,
          ruleId: sv.rule,
          message: sv.message,
        });
      }
      continue;
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      report.parseErrors.push({ line: lineNo, error: 'JSONL entry must be an object' });
      continue;
    }

    report.total += 1;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `line-${lineNo}`;
    const issue = String(obj.issue ?? obj.symptom ?? '').trim();
    const fix = String(obj.fix ?? obj.fixArtifact ?? '').trim();
    const layer = String(obj.layer || 'unknown').trim();
    const category = String(obj.category || obj.layer || 'general').trim();
    const promotedRuleId =
      typeof obj.promotedRuleId === 'string' && obj.promotedRuleId.trim()
        ? obj.promotedRuleId.trim()
        : null;

    if (!obj.id || !obj.status) {
      report.legacyCount += 1;
    }

    let status;
    if (VALID_FAILURE_STATUSES.includes(obj.status)) {
      status = obj.status;
    } else if (promotedRuleId) {
      status = 'promoted';
    } else {
      status = 'open';
    }

    report.byStatus[status] = (report.byStatus[status] || 0) + 1;
    report.byLayer[layer] = (report.byLayer[layer] || 0) + 1;
    report.byCategory[category] = (report.byCategory[category] || 0) + 1;

    if (status === 'promoted') report.promoted += 1;
    else if (status === 'wontfix') report.wontfix += 1;
    else report.open += 1;

    if (!fix) {
      report.missingFix.push({
        line: lineNo,
        id,
        status,
        issue: issue.slice(0, 120),
      });
    }

    const objSecrets = detectSecretViolations(obj);
    const seenKeys = new Set();
    for (const sv of [...lineSecrets, ...objSecrets]) {
      const k = `${sv.rule}:${sv.message}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      report.secretViolations.push({
        line: lineNo,
        id,
        ruleId: sv.rule,
        message: sv.message,
      });
    }
  }

  const baseOk = report.parseErrors.length === 0 && report.secretViolations.length === 0;
  report.ok = strict
    ? baseOk && report.missingFix.length === 0 && report.open === 0
    : baseOk;

  return report;
}

/**
 * Promote an existing failure record (by `id`) to `status: "promoted"` with `promotedRuleId`.
 */
export function promoteFailureRecord(
  repoDir,
  id,
  ruleId,
  { fix = null, promotedAt = new Date().toISOString() } = {}
) {
  const targetId = String(id || '').trim();
  const cleanRuleId = String(ruleId || '').trim();
  if (!targetId) throw new Error('id is required to promote a failure record');
  if (!cleanRuleId) throw new Error('ruleId is required to promote a failure record');
  if (Number.isNaN(Date.parse(promotedAt))) {
    throw new Error(`Invalid promotedAt ISO timestamp "${promotedAt}"`);
  }

  assertNoSecrets(cleanRuleId, 'promotedRuleId');
  if (fix !== null && String(fix).trim()) {
    assertNoSecrets(String(fix).trim(), 'promotion fix');
  }

  const absRepo = path.resolve(repoDir);
  const filePath = path.join(absRepo, FAILURE_LOG_REL_PATH);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Failure log not found at ${FAILURE_LOG_REL_PATH}`);
  }

  const rawLines = readRawLines(filePath);
  let matchedIndex = -1;
  let updatedRecord = null;
  const outLines = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      outLines.push(line);
      continue;
    }

    if (obj && obj.id === targetId) {
      matchedIndex = i;
      updatedRecord = {
        ...obj,
        status: 'promoted',
        promotedRuleId: cleanRuleId,
        promotedAt,
      };
      if (fix !== null && String(fix).trim()) {
        updatedRecord.fix = String(fix).trim().slice(0, 600);
      }
      assertNoSecrets(updatedRecord, `promoted failure record ${targetId}`);
      outLines.push(JSON.stringify(updatedRecord));
    } else {
      outLines.push(line);
    }
  }

  if (matchedIndex === -1 || !updatedRecord) {
    throw new Error(`Failure record "${targetId}" not found in ${FAILURE_LOG_REL_PATH}`);
  }

  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, outLines.join('\n') + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);

  return {
    filePath,
    relPath: FAILURE_LOG_REL_PATH,
    record: updatedRecord,
    total: outLines.length,
  };
}

export function formatFailureAudit(report) {
  const statusTag = report.ok ? 'PASS' : 'FAIL';
  const lines = [
    `Failure-Log Audit (${statusTag}) — ${report.relPath}`,
    `  Total: ${report.total} | Promoted: ${report.promoted} | Open (unpromoted): ${report.open} | Won't Fix: ${report.wontfix}`,
    `  Missing Fix: ${report.missingFix.length} | Secret Violations: ${report.secretViolations.length} | Parse Errors: ${report.parseErrors.length}`,
  ];
  if (report.missingFix.length > 0) {
    lines.push('  Records lacking fix:');
    for (const item of report.missingFix.slice(0, 10)) {
      lines.push(`    - [line ${item.line}] ${item.id} (${item.status}): ${item.issue}`);
    }
  }
  if (report.secretViolations.length > 0) {
    lines.push('  Secret Firewall violations:');
    for (const sv of report.secretViolations.slice(0, 10)) {
      lines.push(`    - [line ${sv.line}] ${sv.id} (${sv.ruleId}): ${sv.message}`);
    }
  }
  if (report.parseErrors.length > 0) {
    lines.push('  Parse errors:');
    for (const pe of report.parseErrors.slice(0, 10)) {
      lines.push(`    - [line ${pe.line}]: ${pe.error}`);
    }
  }
  return lines.join('\n') + '\n';
}
