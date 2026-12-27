/**
 * HarnessKit Core v1.3.0 — Zero-Dependency Allowlist-Only Visual HUD Snapshot Exporter.
 *
 * Default export policy (`includeLessons = false`, allowlist-only):
 *   - Omits raw `memory.jsonl` lesson/nextRule/prose text and raw `failure-log.jsonl`
 *     issue/symptom/rootCause/fix prose so private notes, internal URLs, or accidental
 *     secrets never leak into HUD snapshots.
 *   - Exports ONLY allowlisted totals, structured task/CDR IDs, maturity & configured-vs-verified
 *     counts, graph topology, and explicit public citations.
 *   - Pass `{ includeLessons: true }` (CLI `--include-lessons`) to opt in to raw prose fields.
 *
 * Privacy invariant (Tier-3 wall):
 *   Checks `.harness/operator.local.json` presence and `.gitignore` coverage ONLY.
 *   Private `operator.local.json` contents are NEVER read or exported.
 */

import fs from 'node:fs';
import path from 'node:path';
import { auditRepo, isOperatorLocalIgnored } from './audit.mjs';
import { readSafeTimelineEvents } from './timeline.mjs';
import { parseJsonc } from './jsonc.mjs';
import { summarizeDepartmentMemory } from './subharness.mjs';

export const SNAPSHOT_SCHEMA_VERSION = '1.3.0';
export const DEFAULT_SNAPSHOT_REL_PATH = '.harness/hud-snapshot.json';

const STRUCTURED_ID_REGEX = /\b(?:CDR-\d{4,8}-\d+|PROP-\d+|SHIP-\d+|OPP-\d+|fail-\d+|[A-Z]{2,8}-\d{1,6})\b/g;
const CDR_ID_REGEX = /\bCDR-\d{4,8}-\d+\b/g;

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

function parseJsonl(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function extractAllowlistedIds(text) {
  const matches = String(text || '').match(STRUCTURED_ID_REGEX);
  return matches ? [...new Set(matches)] : [];
}

function extractCdrIds(text) {
  const matches = String(text || '').match(CDR_ID_REGEX);
  return matches ? [...new Set(matches)] : [];
}

function sanitizeAllowlistedMemoryEntry(m, dept, index) {
  const rawTask = String(m?.task || '');
  const isInit = rawTask === 'subharness-init';
  const ids = extractAllowlistedIds(`${m?.taskId || ''} ${rawTask}`);
  const cdrIds = extractCdrIds(`${m?.taskId || ''} ${rawTask}`);
  const taskId = isInit
    ? 'subharness-init'
    : String(m?.taskId || '').trim() || ids[0] || `task-${dept}-${index + 1}`;
  const verifier = String(m?.verifiedBy || m?.reviewer || m?.evaluator || '').trim();
  const independentlyVerified = Boolean(
    m?.independentlyVerified === true ||
      (verifier && verifier !== m?.agentId && verifier !== (m?.department || dept)) ||
      m?.verificationEvidence
  );

  return {
    timestamp: m?.timestamp || null,
    department: m?.department || dept,
    taskId,
    cdrIds,
    outcome: m?.outcome || 'pass',
    agentId: m?.agentId || null,
    delegatedBy: m?.delegatedBy || null,
    independentlyVerified,
    ...(Array.isArray(m?.publicCitations) && m.publicCitations.length > 0
      ? { publicCitations: m.publicCitations.filter((c) => typeof c === 'string') }
      : {}),
  };
}

function sanitizeAllowlistedFailureEntry(f, index) {
  const ids = extractAllowlistedIds(`${f?.id || ''} ${f?.taskId || ''}`);
  const cdrIds = extractCdrIds(`${f?.id || ''} ${f?.taskId || ''} ${f?.promotedRuleId || ''}`);
  return {
    id: f?.id || `fail-${String(index + 1).padStart(3, '0')}`,
    ts: f?.ts || f?.at || null,
    category: f?.category || null,
    layer: f?.layer || null,
    status: f?.status || 'open',
    promotedRuleId: f?.promotedRuleId || null,
    taskId: f?.taskId || (ids.find((id) => id !== f?.id) || null),
    cdrIds,
  };
}

export function isHudSnapshotIgnored(absDir) {
  const gitignore = safeRead(path.join(absDir, '.gitignore'));
  if (!gitignore) return false;
  const lines = gitignore
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const acceptedPatterns = new Set([
    '.harness/hud-snapshot.json',
    '/.harness/hud-snapshot.json',
    'hud-snapshot.json',
    '.harness/*snapshot*.json',
    '.harness/*.json',
    '.harness/',
    '/.harness/',
    '.harness',
  ]);

  let ignored = false;
  for (const line of lines) {
    if (line === '!.harness/hud-snapshot.json' || line === '!/.harness/hud-snapshot.json') {
      ignored = false;
    } else if (acceptedPatterns.has(line)) {
      ignored = true;
    }
  }
  return ignored;
}

function deriveTracesFromSubharnesses(subharnesses, { includeLessons = false } = {}) {
  const realTraces = [];
  const initTraces = [];
  for (const s of subharnesses) {
    const entries = s.memory || [];
    const realEntries = entries.filter((m) => (m.task || m.taskId) && (m.task || m.taskId) !== 'subharness-init');
    const picks = realEntries.length ? realEntries.slice(-2).reverse() : entries.slice(-1);
    for (let idx = 0; idx < picks.length; idx++) {
      const m = picks[idx];
      const label = includeLessons ? m.task || m.taskId : m.taskId || `task-${s.department}-${idx + 1}`;
      const isInit = label === 'subharness-init';
      const trace = {
        id: `trace-${s.department}-${m.timestamp || idx}`,
        title: label,
        department: s.department,
        agent: m.agentId || s.department,
        status: m.outcome || 'pass',
        wall: `${s.readOnlyOnCode ? 'Read-Only on Code' : 'Code Write Scoped'} · Allowed: ${(s.allowedPaths || []).slice(0, 2).join(', ') || 'scoped'} · Denied: .env*`,
        memoryTier: s.department === 'compliance' ? 'tier1' : 'tier2',
        summary: includeLessons
          ? m.lesson || m.metricDelta || 'Outcome logged to department memory.jsonl.'
          : `Outcome: ${m.outcome || 'pass'} (allowlist-only export; pass --include-lessons for prose)`,
      };
      if (isInit) initTraces.push(trace);
      else realTraces.push(trace);
    }
  }
  return [...realTraces, ...initTraces].slice(0, 8);
}

function inspectProgressLedger(absDir) {
  const progressPath = path.join(absDir, '.harness', 'progress.md');
  const raw = safeRead(progressPath);
  if (raw === null) {
    return {
      present: false,
      bytes: 0,
      sessionCount: 0,
      latestSession: null,
    };
  }
  const headings = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^##\s+/.test(l));
  return {
    present: true,
    bytes: Buffer.byteLength(raw, 'utf8'),
    sessionCount: headings.length,
    latestSession: headings.length ? headings[headings.length - 1].replace(/^##\s+/, '') : null,
  };
}

export function exportHudSnapshot(
  repoDir,
  { outputPath = null, repoName = null, writeFile = true, includeLessons = false } = {}
) {
  const absDir = path.resolve(repoDir || process.cwd());
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Directory not found: ${absDir}`);
  }

  const audit = auditRepo(absDir);

  // Settings: deny rule count & Stop hook status
  const settings =
    safeJson(path.join(absDir, '.claude', 'settings.json')) ||
    safeJson(path.join(absDir, '.claude', 'settings.local.json'));
  const denyRuleCount = Array.isArray(settings?.permissions?.deny)
    ? settings.permissions.deny.length
    : 0;
  const hasStopHook = Boolean(settings?.hooks?.Stop?.length);

  // Native agents under .claude/agents/*.md
  const nativeAgents = [];
  const agentsDir = path.join(absDir, '.claude', 'agents');
  if (fs.existsSync(agentsDir) && fs.statSync(agentsDir).isDirectory()) {
    for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        nativeAgents.push(entry.name.replace(/\.md$/, ''));
      }
    }
    nativeAgents.sort();
  }

  // Tier-3 privacy check: presence & .gitignore ONLY — NEVER read operator.local.json!
  const operatorLocalPresent = fs.existsSync(path.join(absDir, '.harness', 'operator.local.json'));
  const operatorLocalGitignored = isOperatorLocalIgnored(absDir);

  // Graph, failure log, decision timeline, and progress ledger metadata
  const graph = safeJson(path.join(absDir, '.harness', 'graph.json'));
  const rawFailures = parseJsonl(safeRead(path.join(absDir, '.harness', 'failure-log.jsonl')));
  const failures = includeLessons
    ? rawFailures
    : rawFailures.map((f, idx) => sanitizeAllowlistedFailureEntry(f, idx));
  const timeline = readSafeTimelineEvents(absDir);
  const progress = inspectProgressLedger(absDir);

  const cdrSet = new Set();
  const publicCitationSet = new Set();
  const aggregateExecution = {
    assigned: 0,
    attempted: 0,
    blocked: 0,
    delivered: 0,
    failed: 0,
    warn: 0,
    independentlyVerified: 0,
  };

  for (const f of rawFailures) {
    for (const cid of extractCdrIds(`${f?.id || ''} ${f?.taskId || ''} ${f?.promotedRuleId || ''}`)) {
      cdrSet.add(cid);
    }
  }

  // Sub-harnesses
  const subharnesses = [];
  const subRoot = path.join(absDir, '.harness', 'subharnesses');
  if (fs.existsSync(subRoot) && fs.statSync(subRoot).isDirectory()) {
    const deptDirs = fs
      .readdirSync(subRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const dept of deptDirs) {
      const deptDir = path.join(subRoot, dept);
      const cfg = safeJson(path.join(deptDir, 'config.json')) || {};
      const ctxRaw = safeRead(path.join(deptDir, 'CONTEXT.md'));
      const memRaw = safeRead(path.join(deptDir, 'memory.jsonl'));
      const rawMemory = parseJsonl(memRaw);
      const executionSummary = summarizeDepartmentMemory(rawMemory, dept);

      for (const k of Object.keys(aggregateExecution)) {
        aggregateExecution[k] += executionSummary[k];
      }

      const exportedMemory = includeLessons
        ? rawMemory
        : rawMemory.map((m, idx) => {
            const safe = sanitizeAllowlistedMemoryEntry(m, dept, idx);
            for (const cid of safe.cdrIds) cdrSet.add(cid);
            if (Array.isArray(safe.publicCitations)) {
              for (const cit of safe.publicCitations) publicCitationSet.add(cit);
            }
            return safe;
          });

      subharnesses.push({
        department: dept,
        displayName: cfg.displayName || dept,
        readOnlyOnCode: Boolean(cfg?.permissions?.readOnlyOnCode ?? (dept !== 'engineering')),
        hasNativeAgent: nativeAgents.includes(dept),
        contextBytes: ctxRaw !== null ? Buffer.byteLength(ctxRaw, 'utf8') : 0,
        allowedPaths: Array.isArray(cfg?.permissions?.allowedPaths) ? cfg.permissions.allowedPaths : [],
        deniedPaths: Array.isArray(cfg?.permissions?.deniedPaths) ? cfg.permissions.deniedPaths : [],
        approvalGates: Array.isArray(cfg.approvalGates) ? cfg.approvalGates : [],
        handoffTargets: Array.isArray(cfg.handoffTargets) ? cfg.handoffTargets : [],
        executionSummary,
        memory: exportedMemory,
      });
    }
  }

  const traces = deriveTracesFromSubharnesses(subharnesses, { includeLessons });
  const snapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    exportPolicy: includeLessons ? 'full-with-lessons' : 'allowlist-only',
    repoName: repoName || path.basename(absDir),
    sourceMode: 'snapshot',
    maturityLevel: audit.maturityLevel,
    maturityScore: audit.score,
    capabilities: audit.capabilities,
    hasStopHook,
    denyRuleCount,
    nativeAgents,
    tier3Presence: {
      operatorLocalPresent,
      operatorLocalGitignored,
      note: 'Presence & .gitignore verified only — private Tier 3 contents are NEVER read or exported.',
    },
    totals: {
      departments: subharnesses.length,
      ...aggregateExecution,
      failures: rawFailures.length,
      openFailures: rawFailures.filter((f) => (f.status || 'open') === 'open').length,
      promotedFailures: rawFailures.filter((f) => f.status === 'promoted').length,
    },
    cdrIds: [...cdrSet].sort(),
    publicCitations: [...publicCitationSet].sort(),
    progress,
    graph,
    subharnesses,
    failures,
    traces,
    timeline,
    timelineCount: timeline.length,
  };

  const serialized = JSON.stringify(snapshot, null, 2) + '\n';
  const resolvedOut = outputPath
    ? path.resolve(absDir, outputPath)
    : path.join(absDir, DEFAULT_SNAPSHOT_REL_PATH);

  if (writeFile) {
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, serialized, 'utf8');
  }

  const snapshotGitignored = isHudSnapshotIgnored(absDir);

  return {
    repoDir: absDir,
    outputPath: writeFile ? resolvedOut : null,
    written: Boolean(writeFile),
    exportPolicy: snapshot.exportPolicy,
    bytes: Buffer.byteLength(serialized, 'utf8'),
    snapshotGitignored,
    summary: {
      repoName: snapshot.repoName,
      exportPolicy: snapshot.exportPolicy,
      maturityLevel: snapshot.maturityLevel,
      maturityScore: snapshot.maturityScore,
      subharnessCount: subharnesses.length,
      nativeAgentCount: nativeAgents.length,
      failureCount: failures.length,
      traceCount: traces.length,
      timelineCount: timeline.length,
      hasGraph: Boolean(graph),
      hasProgress: progress.present,
      tier3Presence: snapshot.tier3Presence,
    },
    snapshot,
  };
}

export function formatSnapshotSummary(res) {
  const s = res.summary;
  const relOut = res.outputPath ? path.relative(res.repoDir, res.outputPath) || res.outputPath : '(stdout only)';
  const t3Status = !s.tier3Presence.operatorLocalPresent
    ? 'not present (clean)'
    : s.tier3Presence.operatorLocalGitignored
      ? 'present & gitignored (contents NOT read)'
      : 'WARNING: present & NOT gitignored (contents NOT read)';
  const giNote = res.snapshotGitignored
    ? 'gitignored (.harness/hud-snapshot.json will never commit to git)'
    : 'tip: add .harness/hud-snapshot.json to .gitignore before committing';

  const lines = [
    `HarnessKit HUD Snapshot Exported (${res.bytes} bytes, policy: ${s.exportPolicy})`,
    ``,
    `- File: ${relOut} (${giNote})`,
    `- Repo: ${s.repoName} | Level ${s.maturityLevel} (${s.maturityScore}/100)`,
    `- Captured: ${s.subharnessCount} sub-harness(es), ${s.nativeAgentCount} native agent(s), ${s.failureCount} failure gate(s), ${s.traceCount} trace(s), ${s.timelineCount} timeline event(s)`,
    `- Tier-3 Privacy: .harness/operator.local.json ${t3Status}`,
    ``,
    `Next: Open HarnessKit HUD (https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/) and drag ${relOut} onto "Import Snapshot (.json)".`,
  ];
  return lines.join('\n') + '\n';
}
