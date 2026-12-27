/**
 * HarnessKit — HA-IDEATION-v1 7-Pass Recursive Cognitive Funnel Engine.
 *
 * Manages tamper-evident, SHA-256 hash-chained ideation provenance ledgers under
 * `.harness/ideation/<slug>/` with strict Tier-3 & Secret Firewall enforcement,
 * deterministic 0..100 audit scoring, USCO human-authorship provenance gates,
 * optional Ed25519 signing (via env var only), and optional decision-timeline logging.
 *
 * Zero external npm dependencies (Node.js 22 built-ins only).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { detectSecretViolations, logTimelineEvent } from './timeline.mjs';

export const SPEC_VERSION = 'HA-IDEATION-v1';
export const CERTIFICATE_VERSION = '1.0.0';
export const IDEATION_BASE_REL = '.harness/ideation';
export const GENESIS_HASH = '0'.repeat(64);

export const VALID_AUTHOR_TYPES = ['human', 'agent'];

export const DEFAULT_ORTHOGONAL_LENSES = [
  'regulatory-enforcement',
  'workflow-bottleneck',
  'zero-egress-sovereignty',
  'platform-ecosystem-gap',
  'unit-economics-inversion',
  'liability-insurance-shift',
  'supply-chain-provenance',
  'legacy-sunset-migration',
  'distribution-asymmetry',
  'adversarial-failure-mode',
];

export const PASS_NAMES = {
  0: 'Constraints & Anti-Portfolio',
  1: 'Orthogonal Lens Divergence',
  2: '4-Vector Asymmetric Mutation',
  3: 'Primary-Source Myth-Busting',
  4: 'Adversarial Red-Team & Kill Register',
  5: 'Positioning & Commercial Spec',
  6: '2028-2030 Future Pre-Mortem',
  7: 'Founder Human Selection & Authorship',
};

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PASS_ID_REGEX = /^pass-(\d{3,})$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const ISO_TS_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const IDEATE_EXTRA_SECRET_RULES = [
  {
    id: 'PERSONAL_EMAIL',
    regex:
      /\b[A-Za-z0-9._%+-]+@(?:gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|protonmail|proton|aol|msn|fastmail|hey)\.[a-z]{2,}\b/i,
    message: 'Contains personal email address (blocked by Tier-3 & Privacy Firewall)',
  },
  {
    id: 'SECRET_ENV_VAR_REF',
    regex:
      /\b(?:APIFY_TOKEN|FORGE_API_TOKEN|STRIPE_SECRET_KEY|AWS_SECRET_ACCESS_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY)\b/,
    message: 'References sensitive secret environment variable name',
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

export function detectIdeationSecretViolations(input) {
  const base = detectSecretViolations(input);
  const violations = [...base];
  const seen = new Set(base.map((v) => `${v.rule}:${v.field}`));

  const entries =
    typeof input === 'string'
      ? [{ field: 'raw', value: input }]
      : collectStringFields(input);

  for (const { field, value } of entries) {
    if (!value) continue;
    for (const rule of IDEATE_EXTRA_SECRET_RULES) {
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

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const k of keys) {
    if (value[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${canonicalJson(value[k])}`);
  }
  return `{${parts.join(',')}}`;
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

export function computeEntryHash(recordWithoutEntryHash) {
  const { entryHash: _omit, ...rest } = recordWithoutEntryHash;
  const prevHash = typeof rest.prevHash === 'string' ? rest.prevHash : '';
  return sha256Hex(`${canonicalJson(rest)}\n${prevHash}`);
}

function validateSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_REGEX.test(slug.trim())) {
    throw new Error(
      `Invalid slug "${slug}" (expected 1-64 lowercase alphanumeric characters, hyphens, or underscores, starting with a-z0-9)`
    );
  }
  return slug.trim();
}

function resolveRunPaths(repoDir, slug) {
  const absDir = path.resolve(repoDir || process.cwd());
  const cleanSlug = validateSlug(slug);
  const runDir = path.join(absDir, IDEATION_BASE_REL, cleanSlug);
  const relRunDir = `${IDEATION_BASE_REL}/${cleanSlug}`;
  return {
    absDir,
    slug: cleanSlug,
    runDir,
    relRunDir,
    manifestPath: path.join(runDir, 'manifest.json'),
    relManifestPath: `${relRunDir}/manifest.json`,
    provenancePath: path.join(runDir, 'provenance.jsonl'),
    relProvenancePath: `${relRunDir}/provenance.jsonl`,
    certificatePath: path.join(runDir, 'provenance-certificate.json'),
    relCertificatePath: `${relRunDir}/provenance-certificate.json`,
  };
}

function parseIsoTimestamp(ts) {
  if (typeof ts !== 'string' || !ts.trim()) return Number.NaN;
  if (!ISO_TS_REGEX.test(ts.trim())) return Number.NaN;
  return Date.parse(ts.trim());
}

function validateSafeRelPath(relPath, fieldName) {
  if (relPath === null || relPath === undefined || relPath === '') return null;
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error(`Field "${fieldName}" must be a non-empty relative path or null`);
  }
  const trimmed = relPath.trim();
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('~') ||
    trimmed.split(/[\\/]/).includes('..')
  ) {
    throw new Error(`Field "${fieldName}" must be a safe repo-relative path ("${trimmed}")`);
  }
  return trimmed;
}

function normalizeStringList(input, { delimiter = ',' } = {}) {
  if (input === null || input === undefined) return [];
  if (Array.isArray(input)) {
    return input.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((v) => String(v).trim()).filter(Boolean);
        }
      } catch {
        // Fall through to delimiter split
      }
    }
    return trimmed
      .split(delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  throw new Error(`Expected array or string list, received ${typeof input}`);
}

export function isValidHttpsUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && parsed.hostname.includes('.');
  } catch {
    return false;
  }
}

function normalizeNonNegativeInt(val, fieldName, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const num = typeof val === 'number' ? val : Number.parseInt(String(val), 10);
  if (!Number.isInteger(num) || num < 0 || String(num) !== String(val).trim()) {
    throw new Error(`Field "${fieldName}" must be a non-negative integer (received "${val}")`);
  }
  return num;
}

function readRawLines(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line, idx) => ({ line: line.trim(), lineNumber: idx + 1 }))
    .filter((entry) => entry.line.length > 0);
}

function nextPassId(existingEntries) {
  let maxNum = 0;
  for (const entry of existingEntries) {
    const m = typeof entry?.id === 'string' ? entry.id.match(PASS_ID_REGEX) : null;
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `pass-${String(maxNum + 1).padStart(3, '0')}`;
}

export function initIdeationRun(
  repoDir,
  {
    slug,
    theme,
    constraints = [],
    antiPortfolioPath = null,
    lenses = null,
    force = false,
    createdAt = null,
  } = {}
) {
  const paths = resolveRunPaths(repoDir, slug);
  if (!fs.existsSync(paths.absDir) || !fs.statSync(paths.absDir).isDirectory()) {
    throw new Error(`Directory not found: ${paths.absDir}`);
  }

  if (typeof theme !== 'string' || !theme.trim()) {
    throw new Error('Field "theme" is required and must be a non-empty string');
  }

  if (fs.existsSync(paths.manifestPath) && !force) {
    throw new Error(
      `Ideation run "${paths.slug}" already exists at ${paths.relManifestPath} (pass --force to overwrite)`
    );
  }

  const normalizedConstraints = normalizeStringList(constraints, { delimiter: ',' });
  const normalizedLenses =
    lenses === null || lenses === undefined || (Array.isArray(lenses) && lenses.length === 0)
      ? [...DEFAULT_ORTHOGONAL_LENSES]
      : normalizeStringList(lenses, { delimiter: ',' });

  if (normalizedLenses.length === 0) {
    throw new Error('Field "lenses" must contain at least one lens');
  }

  const safeAntiPortfolio = validateSafeRelPath(antiPortfolioPath, 'antiPortfolioPath');
  const resolvedCreatedAt =
    createdAt && String(createdAt).trim() ? String(createdAt).trim() : new Date().toISOString();
  if (Number.isNaN(parseIsoTimestamp(resolvedCreatedAt))) {
    throw new Error(`Invalid ISO-8601 createdAt timestamp "${resolvedCreatedAt}"`);
  }

  const manifest = {
    specVersion: SPEC_VERSION,
    slug: paths.slug,
    theme: theme.trim(),
    constraints: normalizedConstraints,
    antiPortfolioPath: safeAntiPortfolio,
    lenses: normalizedLenses,
    createdAt: resolvedCreatedAt,
  };

  const violations = detectIdeationSecretViolations(manifest);
  if (violations.length > 0) {
    throw new Error(
      `Ideation manifest rejected by Secret/Tier-3 Firewall:\n  - ${violations
        .map((v) => `[${v.rule}] ${v.message}`)
        .join('\n  - ')}`
    );
  }

  fs.mkdirSync(paths.runDir, { recursive: true });
  fs.writeFileSync(paths.manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(paths.provenancePath, '', 'utf8');

  return {
    ok: true,
    created: true,
    repoDir: paths.absDir,
    slug: paths.slug,
    runDir: paths.runDir,
    manifestPath: paths.manifestPath,
    provenancePath: paths.provenancePath,
    relManifestPath: paths.relManifestPath,
    relProvenancePath: paths.relProvenancePath,
    manifest,
  };
}

export function validateProvenanceEntry(
  entry,
  { expectedPrevHash = null, seenIds = null, prevTimestampMs = null, lineNumber = null } = {}
) {
  const errors = [];
  const prefix = lineNumber !== null ? `Line ${lineNumber}: ` : '';

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return {
      valid: false,
      chainOk: false,
      errors: [`${prefix}Entry must be a JSON object`],
      secretViolations: [],
      timestampMs: Number.NaN,
    };
  }

  if (typeof entry.id !== 'string' || !PASS_ID_REGEX.test(entry.id)) {
    errors.push(`${prefix}Invalid id "${entry.id}" (expected pass-001 format)`);
  } else if (seenIds && seenIds.has(entry.id)) {
    errors.push(`${prefix}Duplicate entry id "${entry.id}"`);
  }

  const tsMs = parseIsoTimestamp(entry.ts);
  if (Number.isNaN(tsMs)) {
    errors.push(`${prefix}Invalid ISO-8601 timestamp "${entry.ts}"`);
  } else if (prevTimestampMs !== null && !Number.isNaN(prevTimestampMs) && tsMs < prevTimestampMs) {
    errors.push(`${prefix}Non-monotonic timestamp "${entry.ts}" precedes previous pass timestamp`);
  }

  if (!Number.isInteger(entry.pass) || entry.pass < 0 || entry.pass > 7) {
    errors.push(`${prefix}Invalid pass "${entry.pass}" (expected integer 0..7)`);
  }

  if (typeof entry.passName !== 'string' || !entry.passName.trim()) {
    errors.push(`${prefix}Field "passName" must be a non-empty string`);
  }

  if (!VALID_AUTHOR_TYPES.includes(entry.authorType)) {
    errors.push(
      `${prefix}Invalid authorType "${entry.authorType}" (allowed: ${VALID_AUTHOR_TYPES.join(', ')})`
    );
  }

  if (typeof entry.actor !== 'string' || !entry.actor.trim()) {
    errors.push(`${prefix}Field "actor" must be a non-empty string`);
  }

  if (entry.lens !== null && entry.lens !== undefined && typeof entry.lens !== 'string') {
    errors.push(`${prefix}Field "lens" must be a string or null`);
  }

  if (typeof entry.summary !== 'string' || !entry.summary.trim()) {
    errors.push(`${prefix}Field "summary" must be a non-empty string`);
  }

  if (!Array.isArray(entry.sources)) {
    errors.push(`${prefix}Field "sources" must be an array of verified https:// URLs`);
  } else {
    for (const src of entry.sources) {
      if (!isValidHttpsUrl(src)) {
        errors.push(`${prefix}Invalid source URL "${src}" (must be a valid https:// URL)`);
      }
    }
  }

  for (const numField of ['candidatesIn', 'candidatesOut', 'killedCount']) {
    if (!Number.isInteger(entry[numField]) || entry[numField] < 0) {
      errors.push(`${prefix}Field "${numField}" must be a non-negative integer`);
    }
  }

  if (!Array.isArray(entry.killReasons)) {
    errors.push(`${prefix}Field "killReasons" must be an array of strings`);
  } else {
    for (const reason of entry.killReasons) {
      if (typeof reason !== 'string' || !reason.trim()) {
        errors.push(`${prefix}Each entry in "killReasons" must be a non-empty string`);
      }
    }
  }

  if (entry.authorType === 'human') {
    if (typeof entry.humanRationale !== 'string' || !entry.humanRationale.trim()) {
      errors.push(
        `${prefix}Field "humanRationale" is required and must be non-empty when authorType === "human"`
      );
    }
  } else if (
    entry.humanRationale !== null &&
    entry.humanRationale !== undefined &&
    typeof entry.humanRationale !== 'string'
  ) {
    errors.push(`${prefix}Field "humanRationale" must be a string or null`);
  }

  let chainOk = true;
  if (typeof entry.prevHash !== 'string' || !SHA256_HEX_REGEX.test(entry.prevHash)) {
    errors.push(`${prefix}Invalid prevHash (expected 64-char lowercase hex SHA-256)`);
    chainOk = false;
  } else if (expectedPrevHash !== null && entry.prevHash !== expectedPrevHash) {
    errors.push(
      `${prefix}Hash chain broken: prevHash "${entry.prevHash}" does not match expected "${expectedPrevHash}"`
    );
    chainOk = false;
  }

  if (typeof entry.entryHash !== 'string' || !SHA256_HEX_REGEX.test(entry.entryHash)) {
    errors.push(`${prefix}Invalid entryHash (expected 64-char lowercase hex SHA-256)`);
    chainOk = false;
  } else {
    const recomputed = computeEntryHash(entry);
    if (recomputed !== entry.entryHash) {
      errors.push(
        `${prefix}Hash chain tampered: entryHash "${entry.entryHash}" does not match recomputed digest "${recomputed}"`
      );
      chainOk = false;
    }
  }

  const secretViolations = detectIdeationSecretViolations(entry);
  for (const v of secretViolations) {
    errors.push(`${prefix}SECRET/TIER-3 VIOLATION [${v.rule}]: ${v.message}`);
  }

  return {
    valid: errors.length === 0,
    chainOk,
    errors,
    secretViolations,
    timestampMs: tsMs,
  };
}

export function logIdeationPass(
  repoDir,
  {
    slug,
    pass,
    passName = null,
    authorType,
    actor,
    lens = null,
    summary,
    sources = [],
    candidatesIn = 0,
    candidatesOut = 0,
    killedCount = null,
    killReasons = [],
    humanRationale = null,
    ts = null,
  } = {}
) {
  const paths = resolveRunPaths(repoDir, slug);
  if (!fs.existsSync(paths.manifestPath) || !fs.existsSync(paths.provenancePath)) {
    throw new Error(
      `Ideation run "${paths.slug}" not initialized (missing ${paths.relManifestPath} or ${paths.relProvenancePath})`
    );
  }

  const rawLines = readRawLines(paths.provenancePath) || [];
  const existingEntries = [];
  const seenIds = new Set();
  let expectedPrevHash = GENESIS_HASH;
  let lastTsMs = null;

  for (const { line, lineNumber } of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Cannot append: existing provenance line ${lineNumber} is invalid JSON`);
    }
    const existingCheck = validateProvenanceEntry(parsed, {
      expectedPrevHash,
      seenIds,
      prevTimestampMs: lastTsMs,
      lineNumber,
    });
    if (!existingCheck.chainOk) {
      throw new Error(
        `Cannot append onto tampered provenance chain:\n  - ${existingCheck.errors.join('\n  - ')}`
      );
    }
    existingEntries.push(parsed);
    if (typeof parsed.id === 'string') seenIds.add(parsed.id);
    expectedPrevHash = parsed.entryHash;
    if (!Number.isNaN(existingCheck.timestampMs)) {
      lastTsMs =
        lastTsMs === null ? existingCheck.timestampMs : Math.max(lastTsMs, existingCheck.timestampMs);
    }
  }

  const parsedPass =
    typeof pass === 'number' ? pass : Number.parseInt(String(pass ?? '').trim(), 10);
  if (!Number.isInteger(parsedPass) || parsedPass < 0 || parsedPass > 7) {
    throw new Error(`Invalid pass "${pass}" (expected integer 0..7)`);
  }

  const normalizedSources = normalizeStringList(sources, { delimiter: ',' });
  const normalizedKillReasons = normalizeStringList(killReasons, { delimiter: ';' });
  const normalizedCandidatesIn = normalizeNonNegativeInt(candidatesIn, 'candidatesIn', 0);
  const normalizedCandidatesOut = normalizeNonNegativeInt(candidatesOut, 'candidatesOut', 0);
  const defaultKilled = normalizedKillReasons.length > 0 ? normalizedKillReasons.length : 0;
  const normalizedKilledCount = normalizeNonNegativeInt(killedCount, 'killedCount', defaultKilled);

  const normalizedAuthorType = typeof authorType === 'string' ? authorType.trim() : authorType;
  const normalizedRationale =
    typeof humanRationale === 'string' && humanRationale.trim() ? humanRationale.trim() : null;

  const baseRecord = {
    id: nextPassId(existingEntries),
    ts: ts && String(ts).trim() ? String(ts).trim() : new Date().toISOString(),
    pass: parsedPass,
    passName:
      passName && String(passName).trim() ? String(passName).trim() : PASS_NAMES[parsedPass],
    authorType: normalizedAuthorType,
    actor: typeof actor === 'string' ? actor.trim() : actor,
    lens: typeof lens === 'string' && lens.trim() ? lens.trim() : null,
    summary: typeof summary === 'string' ? summary.trim() : summary,
    sources: normalizedSources,
    candidatesIn: normalizedCandidatesIn,
    candidatesOut: normalizedCandidatesOut,
    killedCount: normalizedKilledCount,
    killReasons: normalizedKillReasons,
    humanRationale: normalizedRationale,
    prevHash: expectedPrevHash,
  };

  const entry = {
    ...baseRecord,
    entryHash: computeEntryHash(baseRecord),
  };

  const validation = validateProvenanceEntry(entry, {
    expectedPrevHash,
    seenIds,
    prevTimestampMs: lastTsMs,
  });

  if (!validation.valid) {
    throw new Error(`Ideation pass entry rejected:\n  - ${validation.errors.join('\n  - ')}`);
  }

  fs.appendFileSync(paths.provenancePath, JSON.stringify(entry) + '\n', 'utf8');

  return {
    written: true,
    repoDir: paths.absDir,
    slug: paths.slug,
    provenancePath: paths.provenancePath,
    relProvenancePath: paths.relProvenancePath,
    entry,
  };
}

export function auditIdeationRun(repoDir, { slug, strict = false } = {}) {
  const paths = resolveRunPaths(repoDir, slug);
  const violations = [];
  const checks = [];

  const minPass1Lenses = strict ? 5 : 3;
  const minPass3Sources = strict ? 10 : 3;

  let manifest = null;
  let manifestOk = false;
  if (!fs.existsSync(paths.manifestPath)) {
    violations.push({
      code: 'MISSING_MANIFEST',
      message: `Manifest not found at ${paths.relManifestPath}`,
    });
  } else {
    try {
      const rawManifest = fs.readFileSync(paths.manifestPath, 'utf8');
      const rawManifestSecrets = detectIdeationSecretViolations(rawManifest);
      for (const v of rawManifestSecrets) {
        violations.push({
          code: `SECRET_${v.rule}`,
          file: paths.relManifestPath,
          message: v.message,
        });
      }
      manifest = JSON.parse(rawManifest);
      if (manifest?.specVersion !== SPEC_VERSION) {
        violations.push({
          code: 'INVALID_SPEC_VERSION',
          file: paths.relManifestPath,
          message: `Expected specVersion "${SPEC_VERSION}", found "${manifest?.specVersion}"`,
        });
      } else {
        manifestOk = true;
      }
    } catch (err) {
      violations.push({
        code: 'INVALID_MANIFEST_JSON',
        file: paths.relManifestPath,
        message: `Failed to parse manifest.json: ${err.message}`,
      });
    }
  }

  const entries = [];
  let chainValid = false;
  let secretViolationCount = violations.filter((v) => v.code.startsWith('SECRET_')).length;
  let chainTipHash = GENESIS_HASH;

  if (!fs.existsSync(paths.provenancePath)) {
    violations.push({
      code: 'MISSING_PROVENANCE',
      message: `Provenance ledger not found at ${paths.relProvenancePath}`,
    });
  } else {
    const rawLines = readRawLines(paths.provenancePath) || [];
    const seenIds = new Set();
    let expectedPrevHash = GENESIS_HASH;
    let prevTsMs = null;
    let allLinesChainOk = true;

    for (const { line, lineNumber } of rawLines) {
      const rawSecrets = detectIdeationSecretViolations(line);
      if (rawSecrets.length > 0) {
        for (const v of rawSecrets) {
          secretViolationCount += 1;
          violations.push({
            code: `SECRET_${v.rule}`,
            file: paths.relProvenancePath,
            lineNumber,
            message: `Line ${lineNumber}: ${v.message}`,
          });
        }
      }

      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        allLinesChainOk = false;
        violations.push({
          code: 'INVALID_PROVENANCE_JSON',
          file: paths.relProvenancePath,
          lineNumber,
          message: `Line ${lineNumber}: Invalid JSON (${err.message})`,
        });
        continue;
      }

      const res = validateProvenanceEntry(parsed, {
        expectedPrevHash,
        seenIds,
        prevTimestampMs: prevTsMs,
        lineNumber,
      });

      if (!res.chainOk) {
        allLinesChainOk = false;
        violations.push({
          code: 'CHAIN_TAMPERED',
          file: paths.relProvenancePath,
          lineNumber,
          id: parsed.id || null,
          message: res.errors.filter((e) => e.includes('Hash chain') || e.includes('Hash')).join('; ') ||
            `Line ${lineNumber}: Hash chain integrity failure`,
        });
      }

      const nonSecretNonChainErrors = res.errors.filter(
        (e) =>
          !e.includes('SECRET/TIER-3 VIOLATION') &&
          !e.includes('Hash chain') &&
          !e.includes('prevHash') &&
          !e.includes('entryHash')
      );
      for (const msg of nonSecretNonChainErrors) {
        violations.push({
          code: 'SCHEMA_ERROR',
          file: paths.relProvenancePath,
          lineNumber,
          id: parsed.id || null,
          message: msg,
        });
      }

      entries.push(parsed);
      if (typeof parsed.id === 'string') seenIds.add(parsed.id);
      if (typeof parsed.entryHash === 'string' && SHA256_HEX_REGEX.test(parsed.entryHash)) {
        expectedPrevHash = parsed.entryHash;
        chainTipHash = parsed.entryHash;
      } else {
        allLinesChainOk = false;
      }
      if (!Number.isNaN(res.timestampMs)) {
        prevTsMs = prevTsMs === null ? res.timestampMs : Math.max(prevTsMs, res.timestampMs);
      }
    }

    chainValid = manifestOk && allLinesChainOk && rawLines.length > 0;
  }

  // Aggregate stats across passes
  const passCounts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  const pass1Lenses = new Set();
  const pass3Urls = new Set();
  const allUrls = new Set();
  let pass4KilledCount = 0;
  let pass4KillReasonsCount = 0;
  let humanEntries = 0;
  let agentEntries = 0;
  const humanActors = new Set();
  const pass7HumanSelections = [];

  for (const e of entries) {
    if (Number.isInteger(e.pass) && e.pass >= 0 && e.pass <= 7) {
      passCounts[e.pass] += 1;
    }
    if (e.authorType === 'human') {
      humanEntries += 1;
      if (e.actor) humanActors.add(e.actor);
    } else if (e.authorType === 'agent') {
      agentEntries += 1;
    }

    if (Array.isArray(e.sources)) {
      for (const u of e.sources) {
        if (isValidHttpsUrl(u)) {
          allUrls.add(u.trim());
          if (e.pass === 3) pass3Urls.add(u.trim());
        }
      }
    }

    if (e.pass === 1 && typeof e.lens === 'string' && e.lens.trim()) {
      pass1Lenses.add(e.lens.trim().toLowerCase());
    }

    if (e.pass === 4) {
      if (Number.isInteger(e.killedCount)) pass4KilledCount += e.killedCount;
      if (Array.isArray(e.killReasons)) {
        pass4KillReasonsCount += e.killReasons.filter((r) => typeof r === 'string' && r.trim()).length;
      }
    }

    if (
      e.pass === 7 &&
      e.authorType === 'human' &&
      typeof e.humanRationale === 'string' &&
      e.humanRationale.trim().length > 0
    ) {
      pass7HumanSelections.push({
        id: e.id,
        ts: e.ts,
        actor: e.actor,
        summary: e.summary,
        humanRationale: e.humanRationale.trim(),
      });
    }
  }

  function addCheck(id, label, weight, passed, detail) {
    checks.push({ id, label, weight, earned: passed ? weight : 0, passed, detail });
  }

  // 10 deterministic checks summing to 100
  addCheck(
    'CHAIN_INTEGRITY',
    'SHA-256 Hash Chain & Manifest Integrity',
    15,
    chainValid,
    chainValid
      ? `Intact SHA-256 chain (${entries.length} entries, tip ${chainTipHash.slice(0, 12)})`
      : `Chain invalid or missing (${entries.length} parsed entries)`
  );

  addCheck(
    'SECRET_FIREWALL',
    'Zero Secret / Tier-3 / Personal-Email Leaks',
    15,
    secretViolationCount === 0,
    secretViolationCount === 0
      ? '0 secret/Tier-3/email firewall violations'
      : `${secretViolationCount} secret/Tier-3/email violation(s) detected`
  );

  addCheck(
    'PASS_0_CONSTRAINTS',
    'Pass 0: Constraints & Anti-Portfolio Logged',
    7,
    passCounts[0] >= 1,
    passCounts[0] >= 1
      ? `${passCounts[0]} Pass 0 entry(s) logged`
      : 'Missing Pass 0 (Constraints & Anti-Portfolio) entry'
  );

  addCheck(
    'PASS_1_ORTHOGONAL_LENSES',
    `Pass 1: Orthogonal Lens Divergence (>= ${minPass1Lenses} distinct lenses)`,
    10,
    pass1Lenses.size >= minPass1Lenses,
    `${pass1Lenses.size}/${minPass1Lenses} distinct Pass 1 lenses (${Array.from(pass1Lenses).join(', ') || 'none'})`
  );

  addCheck(
    'PASS_2_ASYMMETRIC_MUTATION',
    'Pass 2: 4-Vector Asymmetric Mutation Logged',
    7,
    passCounts[2] >= 1,
    passCounts[2] >= 1
      ? `${passCounts[2]} Pass 2 entry(s) logged`
      : 'Missing Pass 2 (4-Vector Asymmetric Mutation) entry'
  );

  addCheck(
    'PASS_3_PRIMARY_SOURCES',
    `Pass 3: Primary-Source Myth-Busting (>= ${minPass3Sources} unique HTTPS URLs)`,
    12,
    passCounts[3] >= 1 && pass3Urls.size >= minPass3Sources,
    `${pass3Urls.size}/${minPass3Sources} unique verified https:// URLs across ${passCounts[3]} Pass 3 entry(s)`
  );

  addCheck(
    'PASS_4_RED_TEAM_KILLS',
    'Pass 4: Adversarial Red-Team with Documented Kills',
    10,
    passCounts[4] >= 1 && pass4KilledCount >= 1 && pass4KillReasonsCount >= 1,
    `${passCounts[4]} Pass 4 entry(s), ${pass4KilledCount} killed, ${pass4KillReasonsCount} kill reason(s)`
  );

  addCheck(
    'PASS_5_COMMERCIAL_SPEC',
    'Pass 5: Positioning & Commercial Spec Logged',
    7,
    passCounts[5] >= 1,
    passCounts[5] >= 1
      ? `${passCounts[5]} Pass 5 entry(s) logged`
      : 'Missing Pass 5 (Positioning & Commercial Spec) entry'
  );

  addCheck(
    'PASS_6_FUTURE_PREMORTEM',
    'Pass 6: 2028-2030 Future Pre-Mortem Logged',
    7,
    passCounts[6] >= 1,
    passCounts[6] >= 1
      ? `${passCounts[6]} Pass 6 entry(s) logged`
      : 'Missing Pass 6 (2028-2030 Future Pre-Mortem) entry'
  );

  addCheck(
    'PASS_7_HUMAN_PROVENANCE',
    'Pass 7: Founder Human Selection & Rationale (USCO Provenance)',
    10,
    pass7HumanSelections.length >= 1,
    pass7HumanSelections.length >= 1
      ? `${pass7HumanSelections.length} human-authored Pass 7 selection(s) by ${Array.from(
          new Set(pass7HumanSelections.map((s) => s.actor))
        ).join(', ')}`
      : 'Missing Pass 7 entry with authorType === "human" and non-empty humanRationale'
  );

  const score = checks.reduce((acc, c) => acc + c.earned, 0);
  const allChecksPassed = checks.every((c) => c.passed);
  const ok = allChecksPassed && chainValid && violations.length === 0;

  const passesCovered = Object.entries(passCounts)
    .filter(([, count]) => count > 0)
    .map(([p]) => Number(p));

  const totalEntries = entries.length;
  const humanRatio = totalEntries > 0 ? Number((humanEntries / totalEntries).toFixed(4)) : 0;

  return {
    ok,
    specVersion: SPEC_VERSION,
    repoDir: paths.absDir,
    slug: paths.slug,
    strict: Boolean(strict),
    score,
    chainValid,
    checks,
    violations,
    stats: {
      totalEntries,
      passesCovered,
      passCounts,
      distinctPass1Lenses: Array.from(pass1Lenses),
      distinctPass1LensCount: pass1Lenses.size,
      pass3UniqueSourcesCount: pass3Urls.size,
      totalUniqueSourcesCount: allUrls.size,
      pass4KilledCount,
      pass4KillReasonsCount,
      humanEntries,
      agentEntries,
      humanRatio,
      humanActors: Array.from(humanActors),
      pass7HumanSelections,
      chainTipHash,
      strict: Boolean(strict),
    },
  };
}

function loadEd25519PrivateKeyFromEnv(keyEnv) {
  if (typeof keyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv.trim())) {
    throw new Error(`Invalid --key-env variable name "${keyEnv}"`);
  }
  const envName = keyEnv.trim();
  const raw = process.env[envName];
  if (!raw || !raw.trim()) {
    throw new Error(`Signing key environment variable "${envName}" is not set or empty`);
  }
  const normalizedPem = raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(normalizedPem);
  } catch (err) {
    throw new Error(`Failed to parse Ed25519 private key from env "${envName}": ${err.message}`);
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(
      `Key in env "${envName}" must be Ed25519 (found "${privateKey.asymmetricKeyType}")`
    );
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const publicKeyFingerprintSha256 = sha256Hex(publicKeyPem);
  return { envName, privateKey, publicKeyPem, publicKeyFingerprintSha256 };
}

export function verifyIdeationCertificate(certificate) {
  if (!certificate || typeof certificate !== 'object') {
    return { valid: false, digestValid: false, signatureValid: null, errors: ['Certificate must be an object'] };
  }
  const errors = [];
  const { certificateDigestSha256, signature, ...payload } = certificate;
  const expectedDigest = sha256Hex(canonicalJson(payload));
  const digestValid = certificateDigestSha256 === expectedDigest;
  if (!digestValid) {
    errors.push(
      `Certificate digest mismatch (expected ${expectedDigest}, got ${certificateDigestSha256})`
    );
  }

  let signatureValid = null;
  if (signature !== null && signature !== undefined) {
    if (signature.algorithm !== 'Ed25519' || !signature.publicKeyPem || !signature.valueBase64) {
      signatureValid = false;
      errors.push('Invalid Ed25519 signature block');
    } else {
      try {
        const pubKey = crypto.createPublicKey(signature.publicKeyPem);
        signatureValid = crypto.verify(
          null,
          Buffer.from(canonicalJson({ ...payload, certificateDigestSha256 }), 'utf8'),
          pubKey,
          Buffer.from(signature.valueBase64, 'base64')
        );
        if (!signatureValid) {
          errors.push('Ed25519 signature verification failed');
        }
      } catch (err) {
        signatureValid = false;
        errors.push(`Ed25519 verification error: ${err.message}`);
      }
    }
  }

  return {
    valid: errors.length === 0 && digestValid && (signatureValid === null || signatureValid === true),
    digestValid,
    signatureValid,
    errors,
  };
}

export function sealIdeationRun(
  repoDir,
  {
    slug,
    strict = false,
    keyEnv = null,
    logTimeline = false,
    sealedAt = null,
  } = {}
) {
  const paths = resolveRunPaths(repoDir, slug);
  const audit = auditIdeationRun(paths.absDir, { slug: paths.slug, strict });

  if (!audit.ok) {
    const failedChecks = audit.checks
      .filter((c) => !c.passed)
      .map((c) => `${c.id}: ${c.detail}`);
    const violationMsgs = audit.violations.map((v) => `${v.code}: ${v.message}`);
    throw new Error(
      `Cannot seal ideation run "${paths.slug}" (audit score ${audit.score}/100):\n  - ${[
        ...failedChecks,
        ...violationMsgs,
      ].join('\n  - ')}`
    );
  }

  const manifestRaw = fs.readFileSync(paths.manifestPath, 'utf8');
  const provenanceRaw = fs.readFileSync(paths.provenancePath, 'utf8');
  const manifest = JSON.parse(manifestRaw);

  const resolvedSealedAt =
    sealedAt && String(sealedAt).trim() ? String(sealedAt).trim() : new Date().toISOString();
  if (Number.isNaN(parseIsoTimestamp(resolvedSealedAt))) {
    throw new Error(`Invalid ISO-8601 sealedAt timestamp "${resolvedSealedAt}"`);
  }

  const { stats } = audit;
  const humanSharePct =
    stats.totalEntries > 0 ? Number(((stats.humanEntries / stats.totalEntries) * 100).toFixed(2)) : 0;

  const payload = {
    specVersion: SPEC_VERSION,
    certificateVersion: CERTIFICATE_VERSION,
    slug: paths.slug,
    theme: manifest.theme,
    sealedAt: resolvedSealedAt,
    audit: {
      ok: audit.ok,
      strict: Boolean(strict),
      score: audit.score,
      chainValid: audit.chainValid,
    },
    chain: {
      algorithm: 'SHA-256',
      genesisHash: GENESIS_HASH,
      tipHash: stats.chainTipHash,
      entryCount: stats.totalEntries,
      provenanceFileSha256: sha256Hex(provenanceRaw),
      manifestFileSha256: sha256Hex(manifestRaw),
    },
    authorship: {
      humanEntries: stats.humanEntries,
      agentEntries: stats.agentEntries,
      totalEntries: stats.totalEntries,
      humanSharePct,
      humanActors: stats.humanActors,
      pass7HumanSelections: stats.pass7HumanSelections,
    },
    evidence: {
      distinctPass1Lenses: stats.distinctPass1Lenses,
      pass3VerifiedSourceUrlsCount: stats.pass3UniqueSourcesCount,
      totalVerifiedSourceUrlsCount: stats.totalUniqueSourcesCount,
      pass4KilledCount: stats.pass4KilledCount,
      pass4KillReasonsCount: stats.pass4KillReasonsCount,
    },
  };

  const certificateDigestSha256 = sha256Hex(canonicalJson(payload));

  let signature = null;
  if (keyEnv) {
    const keyInfo = loadEd25519PrivateKeyFromEnv(keyEnv);
    const signingPayload = canonicalJson({ ...payload, certificateDigestSha256 });
    const sigBuf = crypto.sign(null, Buffer.from(signingPayload, 'utf8'), keyInfo.privateKey);
    signature = {
      algorithm: 'Ed25519',
      keyEnv: keyInfo.envName,
      publicKeyPem: keyInfo.publicKeyPem,
      publicKeyFingerprintSha256: keyInfo.publicKeyFingerprintSha256,
      valueBase64: sigBuf.toString('base64'),
    };
  }

  const certificate = {
    ...payload,
    certificateDigestSha256,
    signature,
  };

  fs.writeFileSync(paths.certificatePath, JSON.stringify(certificate, null, 2) + '\n', 'utf8');

  let timelineEvent = null;
  if (logTimeline) {
    const rawTitle = `Sealed ideation run: ${paths.slug}`;
    const title = rawTitle.length <= 72 ? rawTitle : rawTitle.slice(0, 72);
    const threadTitle = `Ideation: ${manifest.theme}`.slice(0, 72);
    const tlRes = logTimelineEvent(paths.absDir, {
      type: 'decision',
      from: 'founder',
      to: ['ceo', 'vault_tier1'],
      threadId: `thr-ideate-${paths.slug}`,
      threadTitle,
      title,
      summary: `Sealed ${SPEC_VERSION} run "${paths.slug}" (${audit.score}/100, ${stats.humanEntries} human / ${stats.agentEntries} agent entries, ${stats.totalUniqueSourcesCount} verified HTTPS URLs, tip ${stats.chainTipHash.slice(0, 12)}).`,
      artifact: paths.relCertificatePath,
      vaultTier: 'tier1',
      metrics: {
        score: audit.score,
        humanEntries: stats.humanEntries,
        agentEntries: stats.agentEntries,
        verifiedSources: stats.totalUniqueSourcesCount,
        signed: Boolean(signature),
      },
      ts: resolvedSealedAt,
    });
    timelineEvent = tlRes.event;
  }

  return {
    ok: true,
    sealed: true,
    signed: Boolean(signature),
    repoDir: paths.absDir,
    slug: paths.slug,
    certificatePath: paths.certificatePath,
    relCertificatePath: paths.relCertificatePath,
    certificate,
    timelineEvent,
  };
}

export function formatIdeateAudit(res) {
  const status = res.ok ? 'PASS' : 'FAIL';
  const lines = [
    `HarnessKit Ideate Audit (${res.specVersion}): ${status} — ${res.score}/100`,
    `- Slug: ${res.slug} (${res.strict ? 'strict' : 'standard'} mode)`,
    `- Hash Chain: ${res.chainValid ? 'INTACT' : 'BROKEN'} (${res.stats.totalEntries} entries, tip ${res.stats.chainTipHash.slice(0, 12)})`,
    `- Authorship: ${res.stats.humanEntries} human / ${res.stats.agentEntries} agent (${(res.stats.humanRatio * 100).toFixed(1)}% human)`,
    `- Evidence: ${res.stats.distinctPass1LensCount} Pass-1 lenses, ${res.stats.pass3UniqueSourcesCount} Pass-3 HTTPS URLs, ${res.stats.pass4KilledCount} red-team kill(s)`,
    '',
    'Checks:',
  ];
  for (const c of res.checks) {
    const icon = c.passed ? '[PASS]' : '[FAIL]';
    lines.push(`  ${icon} ${c.id} (${c.earned}/${c.weight}): ${c.detail}`);
  }
  if (res.violations.length > 0) {
    lines.push('', 'Violations:');
    for (const v of res.violations) {
      lines.push(`  - [${v.code}] ${v.message}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function formatIdeateSeal(res) {
  const lines = [
    `HarnessKit Ideate Seal (${res.certificate.specVersion}): SEALED`,
    `- Slug: ${res.slug}`,
    `- Certificate: ${res.relCertificatePath}`,
    `- Audit Score: ${res.certificate.audit.score}/100 (${res.certificate.audit.strict ? 'strict' : 'standard'})`,
    `- Chain Tip SHA-256: ${res.certificate.chain.tipHash}`,
    `- Certificate Digest SHA-256: ${res.certificate.certificateDigestSha256}`,
    `- Authorship: ${res.certificate.authorship.humanEntries} human / ${res.certificate.authorship.agentEntries} agent (${res.certificate.authorship.humanSharePct}% human)`,
    `- Verified HTTPS Sources: ${res.certificate.evidence.totalVerifiedSourceUrlsCount}`,
    `- Signature: ${res.signed ? `Ed25519 (keyEnv=${res.certificate.signature.keyEnv}, fp=${res.certificate.signature.publicKeyFingerprintSha256.slice(0, 16)})` : 'unsigned (SHA-256 only)'}`,
  ];
  if (res.timelineEvent) {
    lines.push(`- Timeline Event: ${res.timelineEvent.id} (${res.timelineEvent.threadId})`);
  }
  return lines.join('\n') + '\n';
}
