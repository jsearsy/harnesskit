/**
 * HarnessKit — Persistent Time-Series Decision & Flow Engine (Tier-1 Universal).
 *
 * Manages an append-only, causally linked JSONL ledger at `.harness/decision-timeline.jsonl`
 * shared with the 3D Spatial Clean Room Engine and Visual HUD Snapshot Exporter.
 *
 * Strict Tier-3 & Secret Firewall:
 *   Rejects any event whose fields or artifact path reference `.env`, `operator.local.json`,
 *   API tokens/keys (`ghp_`, `apify_api_`, `sk_live_`, `ATATT`, `Bearer `), or obvious
 *   credentials so zero secrets ever enter git-tracked `.harness/decision-timeline.jsonl`.
 */

import fs from 'node:fs';
import path from 'node:path';

export const TIMELINE_REL_PATH = '.harness/decision-timeline.jsonl';
export const MAX_TITLE_LENGTH = 72;

export const VALID_EVENT_TYPES = [
  'question',
  'research',
  'proposal',
  'dissent',
  'decision',
  'execution',
  'audit',
  'vault_commit',
];

export const VALID_FROM_NODES = [
  'founder',
  'intake',
  'ceo',
  'cpo',
  'cfo',
  'cto',
  'cmo',
  'cco',
];

export const VALID_TO_NODES = [
  'intake',
  'ceo',
  'cpo',
  'cfo',
  'cto',
  'cmo',
  'cco',
  'vault_tier1',
  'vault_tier2',
  'vault_tier3',
];

export const VALID_VAULT_TIERS = ['tier1', 'tier2', 'tier3'];

const EVENT_ID_REGEX = /^evt-(\d{3,})$/;

const SECRET_RULES = [
  {
    id: 'DOTENV_REF',
    regex: /(?:^|[\s"'`/\\(=:,;])\.env(?:\.[A-Za-z0-9_.-]+)?(?=$|[\s"'`/\\):,;])/i,
    message: 'References .env file (blocked by Tier-3 & Secret Firewall)',
  },
  {
    id: 'TIER3_OPERATOR_LOCAL',
    regex: /operator\.local\.json/i,
    message: 'References private Tier-3 operator.local.json (blocked by Tier-3 Firewall)',
  },
  {
    id: 'GITHUB_TOKEN',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_-]*/,
    message: 'Contains GitHub token pattern (ghp_/gho_/ghu_/ghs_/ghr_)',
  },
  {
    id: 'GITHUB_PAT_FINE',
    regex: /\bgithub_pat_[A-Za-z0-9_]+/,
    message: 'Contains GitHub fine-grained PAT pattern (github_pat_)',
  },
  {
    id: 'APIFY_TOKEN',
    regex: /\bapify_api_[A-Za-z0-9_-]*/i,
    message: 'Contains Apify API token pattern (apify_api_)',
  },
  {
    id: 'STRIPE_KEY',
    regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]*/i,
    message: 'Contains Stripe API key pattern (sk_live_/sk_test_)',
  },
  {
    id: 'ATLASSIAN_TOKEN',
    regex: /\bATATT[A-Za-z0-9_=-]*/,
    message: 'Contains Atlassian API token pattern (ATATT)',
  },
  {
    id: 'BEARER_AUTH',
    regex: /\bBearer\s+\S+/i,
    message: 'Contains Bearer authorization token',
  },
  {
    id: 'AI_PROVIDER_KEY',
    regex: /\bsk-(?:ant|proj)-[A-Za-z0-9_-]+/i,
    message: 'Contains AI provider API key pattern (sk-ant-/sk-proj-)',
  },
  {
    id: 'AWS_ACCESS_KEY',
    regex: /\bAKIA[0-9A-Z]{16}\b/,
    message: 'Contains AWS access key ID pattern (AKIA...)',
  },
  {
    id: 'SLACK_TOKEN',
    regex: /\bxox[baprs]-[A-Za-z0-9-]+/,
    message: 'Contains Slack token pattern',
  },
  {
    id: 'PRIVATE_KEY_BLOCK',
    regex: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----/,
    message: 'Contains PEM private key block',
  },
  {
    id: 'CREDENTIAL_ASSIGNMENT',
    regex: /\b(?:API_KEY|APIFY_TOKEN|FORGE_API_TOKEN|GITHUB_TOKEN|STRIPE_SECRET_KEY|AWS_SECRET_ACCESS_KEY|ACCESS_TOKEN|PRIVATE_KEY|SECRET_KEY|DB_PASSWORD|PASSWORD)\s*[:=]\s*["']?[^\s"']{3,}/i,
    message: 'Contains inline credential assignment',
  },
  {
    id: 'SECRETS_PATH',
    regex: /(?:^|[\s"'`/\\])(?:\.ssh\/|secrets\/|id_rsa\b|id_ed25519\b)/i,
    message: 'References private secrets or SSH key path',
  },
];

function collectStringFields(value, fieldPath = 'root', out = []) {
  if (typeof value === 'string') {
    out.push({ field: fieldPath, value });
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectStringFields(value[i], `${fieldPath}[${i}]`, out);
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push({ field: `${fieldPath}.${k}`, value: k });
      collectStringFields(v, `${fieldPath}.${k}`, out);
    }
  }
  return out;
}

export function detectSecretViolations(input) {
  const violations = [];
  const entries =
    typeof input === 'string'
      ? [{ field: 'raw', value: input }]
      : collectStringFields(input);

  const seen = new Set();
  for (const { field, value } of entries) {
    if (!value) continue;
    for (const rule of SECRET_RULES) {
      if (rule.regex.test(value)) {
        const key = `${rule.id}:${field}`;
        if (!seen.has(key)) {
          seen.add(key);
          violations.push({
            rule: rule.id,
            field,
            message: `${rule.message} (field: ${field})`,
          });
        }
      }
    }
  }
  return violations;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function parseIsoTimestamp(ts) {
  if (typeof ts !== 'string' || !ts.trim()) return Number.NaN;
  // Require ISO-8601 date-time structure (YYYY-MM-DDTHH:mm:ss...)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(ts.trim())) {
    return Number.NaN;
  }
  return Date.parse(ts.trim());
}

export function validateTimelineEvent(
  evt,
  { seenIds = null, prevTimestampMs = null, lineNumber = null } = {}
) {
  const errors = [];
  const prefix = lineNumber !== null ? `Line ${lineNumber}: ` : '';

  if (!isPlainObject(evt)) {
    return {
      valid: false,
      errors: [`${prefix}Event must be a JSON object`],
      secretViolations: [],
      timestampMs: Number.NaN,
    };
  }

  // id
  if (typeof evt.id !== 'string' || !EVENT_ID_REGEX.test(evt.id)) {
    errors.push(`${prefix}Invalid id "${evt.id}" (expected evt-001 format)`);
  } else if (seenIds && seenIds.has(evt.id)) {
    errors.push(`${prefix}Duplicate event id "${evt.id}"`);
  }

  // ts
  const tsMs = parseIsoTimestamp(evt.ts);
  if (Number.isNaN(tsMs)) {
    errors.push(`${prefix}Invalid ISO-8601 timestamp "${evt.ts}"`);
  } else if (prevTimestampMs !== null && !Number.isNaN(prevTimestampMs) && tsMs < prevTimestampMs) {
    errors.push(
      `${prefix}Non-monotonic timestamp "${evt.ts}" precedes previous event timestamp`
    );
  }

  // type
  if (!VALID_EVENT_TYPES.includes(evt.type)) {
    errors.push(
      `${prefix}Invalid type "${evt.type}" (allowed: ${VALID_EVENT_TYPES.join(', ')})`
    );
  }

  // from
  if (!VALID_FROM_NODES.includes(evt.from)) {
    errors.push(
      `${prefix}Invalid from node "${evt.from}" (allowed: ${VALID_FROM_NODES.join(', ')})`
    );
  }

  // to
  if (!Array.isArray(evt.to) || evt.to.length === 0) {
    errors.push(`${prefix}Field "to" must be a non-empty array of target nodes`);
  } else {
    for (const target of evt.to) {
      if (!VALID_TO_NODES.includes(target)) {
        errors.push(
          `${prefix}Invalid target node "${target}" in "to" (allowed: ${VALID_TO_NODES.join(', ')})`
        );
      }
    }
  }

  // parentId
  if (evt.parentId !== null && evt.parentId !== undefined) {
    if (typeof evt.parentId !== 'string' || !EVENT_ID_REGEX.test(evt.parentId)) {
      errors.push(`${prefix}Invalid parentId "${evt.parentId}" (must be null or evt-NNN)`);
    } else if (evt.parentId === evt.id) {
      errors.push(`${prefix}Event "${evt.id}" cannot reference itself as parentId`);
    } else if (seenIds && !seenIds.has(evt.parentId)) {
      errors.push(
        `${prefix}Unknown or non-causal parentId "${evt.parentId}" (must reference an existing earlier event)`
      );
    }
  }

  // threadId & threadTitle
  if (typeof evt.threadId !== 'string' || !evt.threadId.trim()) {
    errors.push(`${prefix}Field "threadId" must be a non-empty string`);
  }
  if (evt.threadTitle !== null && evt.threadTitle !== undefined && typeof evt.threadTitle !== 'string') {
    errors.push(`${prefix}Field "threadTitle" must be a string or null`);
  }

  // title
  if (typeof evt.title !== 'string' || !evt.title.trim()) {
    errors.push(`${prefix}Field "title" must be a non-empty string`);
  } else if (evt.title.length > MAX_TITLE_LENGTH) {
    errors.push(
      `${prefix}Field "title" exceeds ${MAX_TITLE_LENGTH} characters (${evt.title.length} chars)`
    );
  }

  // summary
  if (typeof evt.summary !== 'string' || !evt.summary.trim()) {
    errors.push(`${prefix}Field "summary" must be a non-empty string`);
  }

  // artifact
  if (evt.artifact !== null && evt.artifact !== undefined) {
    if (typeof evt.artifact !== 'string' || !evt.artifact.trim()) {
      errors.push(`${prefix}Field "artifact" must be a non-empty relative path string or null`);
    } else if (
      evt.artifact.startsWith('/') ||
      evt.artifact.startsWith('~') ||
      evt.artifact.split(/[\\/]/).includes('..')
    ) {
      errors.push(`${prefix}Field "artifact" must be a safe repo-relative path ("${evt.artifact}")`);
    }
  }

  // vaultTier
  if (evt.vaultTier !== null && evt.vaultTier !== undefined) {
    if (!VALID_VAULT_TIERS.includes(evt.vaultTier)) {
      errors.push(
        `${prefix}Invalid vaultTier "${evt.vaultTier}" (allowed: ${VALID_VAULT_TIERS.join(', ')} or null)`
      );
    }
  }

  // metrics
  if (evt.metrics !== null && evt.metrics !== undefined && !isPlainObject(evt.metrics)) {
    errors.push(`${prefix}Field "metrics" must be a JSON object or null`);
  }

  // Strict Tier-3 & Secret Firewall
  const secretViolations = detectSecretViolations(evt);
  for (const v of secretViolations) {
    errors.push(`${prefix}SECRET/TIER-3 VIOLATION [${v.rule}]: ${v.message}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    secretViolations,
    timestampMs: tsMs,
  };
}

function resolveTimelinePath(repoDir) {
  const absDir = path.resolve(repoDir || process.cwd());
  return {
    absDir,
    filePath: path.join(absDir, TIMELINE_REL_PATH),
    relPath: TIMELINE_REL_PATH,
  };
}

function readRawLines(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line, idx) => ({ line: line.trim(), lineNumber: idx + 1 }))
    .filter((entry) => entry.line.length > 0);
}

export function initTimeline(repoDir) {
  const { absDir, filePath, relPath } = resolveTimelinePath(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '', 'utf8');
    return {
      repoDir: absDir,
      path: filePath,
      relPath,
      created: true,
      existingCount: 0,
    };
  }
  const lines = readRawLines(filePath) || [];
  return {
    repoDir: absDir,
    path: filePath,
    relPath,
    created: false,
    existingCount: lines.length,
  };
}

function nextEventId(existingEvents) {
  let maxNum = 0;
  for (const evt of existingEvents) {
    const m = typeof evt?.id === 'string' ? evt.id.match(EVENT_ID_REGEX) : null;
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `evt-${String(maxNum + 1).padStart(3, '0')}`;
}

export function logTimelineEvent(
  repoDir,
  {
    type,
    from,
    to,
    title,
    summary,
    parentId = null,
    threadId = 'thr-general',
    threadTitle = null,
    artifact = null,
    vaultTier = null,
    metrics = null,
    ts = null,
  } = {}
) {
  const { absDir, filePath, relPath } = resolveTimelinePath(repoDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  // Ensure timeline file exists without overwriting
  if (!fs.existsSync(filePath)) {
    initTimeline(absDir);
  }

  const rawLines = readRawLines(filePath) || [];
  const existingEvents = [];
  const seenIds = new Set();
  let lastTsMs = null;
  const threadTitles = new Map();

  for (const { line, lineNumber } of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Cannot append: existing timeline line ${lineNumber} is invalid JSON`);
    }
    existingEvents.push(parsed);
    if (typeof parsed.id === 'string') seenIds.add(parsed.id);
    if (typeof parsed.threadId === 'string' && parsed.threadTitle) {
      threadTitles.set(parsed.threadId, parsed.threadTitle);
    }
    const parsedMs = parseIsoTimestamp(parsed.ts);
    if (!Number.isNaN(parsedMs)) lastTsMs = parsedMs;
  }

  // Normalize `to`
  const toList = Array.isArray(to)
    ? to.map((s) => String(s).trim()).filter(Boolean)
    : typeof to === 'string'
      ? to.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

  // Normalize `metrics`
  let parsedMetrics = null;
  if (typeof metrics === 'string' && metrics.trim()) {
    try {
      parsedMetrics = JSON.parse(metrics);
    } catch (err) {
      throw new Error(`Invalid JSON for --metrics: ${err.message}`);
    }
  } else if (metrics !== null && metrics !== undefined) {
    parsedMetrics = metrics;
  }

  const normalizedThreadId = String(threadId || 'thr-general').trim() || 'thr-general';
  const resolvedThreadTitle =
    threadTitle && String(threadTitle).trim()
      ? String(threadTitle).trim()
      : threadTitles.get(normalizedThreadId) || normalizedThreadId;

  const event = {
    id: nextEventId(existingEvents),
    ts: ts && String(ts).trim() ? String(ts).trim() : new Date().toISOString(),
    type: typeof type === 'string' ? type.trim() : type,
    from: typeof from === 'string' ? from.trim() : from,
    to: toList,
    parentId: parentId && String(parentId).trim() ? String(parentId).trim() : null,
    threadId: normalizedThreadId,
    threadTitle: resolvedThreadTitle,
    title: typeof title === 'string' ? title.trim() : title,
    summary: typeof summary === 'string' ? summary.trim() : summary,
    artifact: artifact && String(artifact).trim() ? String(artifact).trim() : null,
    vaultTier: vaultTier && String(vaultTier).trim() ? String(vaultTier).trim() : null,
    metrics: parsedMetrics,
  };

  const check = validateTimelineEvent(event, { seenIds, prevTimestampMs: lastTsMs });
  if (!check.valid) {
    throw new Error(`Timeline event rejected:\n  - ${check.errors.join('\n  - ')}`);
  }

  fs.appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf8');

  return {
    written: true,
    repoDir: absDir,
    path: filePath,
    relPath,
    event,
  };
}

export function listTimelineEvents(repoDir, { type = null, threadId = null } = {}) {
  const { absDir, filePath, relPath } = resolveTimelinePath(repoDir);
  if (!fs.existsSync(filePath)) {
    return {
      repoDir: absDir,
      path: filePath,
      relPath,
      exists: false,
      totalCount: 0,
      count: 0,
      threads: [],
      events: [],
    };
  }

  const rawLines = readRawLines(filePath) || [];
  const allEvents = [];
  for (const { line } of rawLines) {
    try {
      allEvents.push(JSON.parse(line));
    } catch {
      // Skip unparseable lines in list; `verify` reports them explicitly.
    }
  }

  let filtered = allEvents;
  if (type) {
    filtered = filtered.filter((e) => e.type === type);
  }
  if (threadId) {
    filtered = filtered.filter((e) => e.threadId === threadId);
  }

  const threadMap = new Map();
  for (const evt of filtered) {
    if (!evt.threadId) continue;
    if (!threadMap.has(evt.threadId)) {
      threadMap.set(evt.threadId, {
        threadId: evt.threadId,
        threadTitle: evt.threadTitle || evt.threadId,
        count: 0,
      });
    }
    threadMap.get(evt.threadId).count += 1;
  }

  return {
    repoDir: absDir,
    path: filePath,
    relPath,
    exists: true,
    totalCount: allEvents.length,
    count: filtered.length,
    threads: Array.from(threadMap.values()),
    events: filtered,
  };
}

export function formatTimelineList(res) {
  if (!res.exists) {
    return `No decision timeline found at ${res.relPath}. Run \`harnesskit timeline init\` to create one.\n`;
  }
  if (res.count === 0) {
    return `Decision Timeline (${res.relPath}): 0 matching event(s) (total: ${res.totalCount}).\n`;
  }
  const lines = [
    `Decision Timeline (${res.relPath}) — ${res.count} event(s) across ${res.threads.length} thread(s)`,
    ``,
  ];
  for (const evt of res.events) {
    const parentTag = evt.parentId ? ` <- ${evt.parentId}` : '';
    const targets = Array.isArray(evt.to) ? evt.to.join(',') : '';
    const vaultTag = evt.vaultTier ? ` [${evt.vaultTier}]` : '';
    lines.push(
      `${evt.id} | ${evt.ts} | [${evt.type}] ${evt.from} -> ${targets}${parentTag}${vaultTag}`
    );
    lines.push(`  (${evt.threadId}) ${evt.title}`);
    if (evt.artifact) {
      lines.push(`  artifact: ${evt.artifact}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function verifyTimeline(repoDir) {
  const { absDir, filePath, relPath } = resolveTimelinePath(repoDir);
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      repoDir: absDir,
      path: filePath,
      relPath,
      exists: false,
      eventCount: 0,
      threadCount: 0,
      secretViolationCount: 0,
      secretViolations: [],
      errors: [`Timeline file not found: ${relPath} (run \`harnesskit timeline init\`)`],
    };
  }

  const rawLines = readRawLines(filePath) || [];
  const errors = [];
  const secretViolations = [];
  const seenIds = new Set();
  const threadIds = new Set();
  let prevTimestampMs = null;
  let validEventCount = 0;

  for (const { line, lineNumber } of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      errors.push(`Line ${lineNumber}: Invalid JSON (${err.message})`);
      // Still scan raw text for secrets even when JSON is malformed
      const rawSecrets = detectSecretViolations(line);
      for (const v of rawSecrets) {
        secretViolations.push({ lineNumber, ...v });
        errors.push(`Line ${lineNumber}: SECRET/TIER-3 VIOLATION [${v.rule}]: ${v.message}`);
      }
      continue;
    }

    const res = validateTimelineEvent(parsed, {
      seenIds,
      prevTimestampMs,
      lineNumber,
    });

    if (res.secretViolations.length > 0) {
      for (const v of res.secretViolations) {
        secretViolations.push({ lineNumber, id: parsed.id || null, ...v });
      }
    }

    if (!res.valid) {
      errors.push(...res.errors);
    } else {
      validEventCount += 1;
    }

    if (typeof parsed.id === 'string' && EVENT_ID_REGEX.test(parsed.id)) {
      seenIds.add(parsed.id);
    }
    if (typeof parsed.threadId === 'string' && parsed.threadId.trim()) {
      threadIds.add(parsed.threadId);
    }
    if (!Number.isNaN(res.timestampMs)) {
      prevTimestampMs =
        prevTimestampMs === null ? res.timestampMs : Math.max(prevTimestampMs, res.timestampMs);
    }
  }

  return {
    valid: errors.length === 0,
    repoDir: absDir,
    path: filePath,
    relPath,
    exists: true,
    eventCount: rawLines.length,
    validEventCount,
    threadCount: threadIds.size,
    secretViolationCount: secretViolations.length,
    secretViolations,
    errors,
  };
}

export function formatTimelineVerify(res) {
  const status = res.valid ? 'PASS' : 'FAIL';
  const lines = [
    `HarnessKit Timeline Verify: ${status}`,
    `- File: ${res.relPath}`,
    `- Events: ${res.eventCount} (${res.threadCount} thread(s))`,
    `- Secret/Tier-3 Violations: ${res.secretViolationCount}`,
  ];
  if (res.errors.length > 0) {
    lines.push('', 'Errors:');
    for (const err of res.errors) {
      lines.push(`  - ${err}`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * Safely reads valid, non-secret timeline events for `harnesskit snapshot`.
 * Returns `[]` if the file does not exist; skips malformed or secret-tainted lines.
 */
export function readSafeTimelineEvents(repoDir) {
  const { filePath } = resolveTimelinePath(repoDir);
  if (!fs.existsSync(filePath)) return [];
  const rawLines = readRawLines(filePath) || [];
  const safeEvents = [];
  const seenIds = new Set();

  for (const { line } of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (detectSecretViolations(line).length > 0) continue;
    const res = validateTimelineEvent(parsed, { seenIds });
    if (!res.valid) continue;
    seenIds.add(parsed.id);
    safeEvents.push(parsed);
  }
  return safeEvents;
}
