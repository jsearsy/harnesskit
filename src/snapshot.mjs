/**
 * HarnessKit v1.2.3 — Zero-Dependency Visual HUD Snapshot Exporter.
 *
 * Reads local .harness/ metadata (subharnesses, CONTEXT.md byte sizes, memory.jsonl,
 * failure-log.jsonl, graph.json, progress.md summary, .claude/agents/*.md, and
 * .claude/settings.json counts) and emits a self-contained JSON snapshot matching
 * the exact schema expected by HarnessKit HUD PWA's "Import Snapshot (.json)" loader.
 *
 * Privacy invariant (Tier-3 wall):
 *   Checks .harness/operator.local.json presence and .gitignore coverage ONLY.
 *   Private operator.local.json contents are NEVER read or exported.
 */

import fs from 'node:fs';
import path from 'node:path';
import { auditRepo, isOperatorLocalIgnored } from './audit.mjs';

export const SNAPSHOT_SCHEMA_VERSION = '1.2.3';
export const DEFAULT_SNAPSHOT_REL_PATH = '.harness/hud-snapshot.json';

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
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseJsonl(raw) {
  return String(raw || '')
    .split('\n')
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

export function isHudSnapshotIgnored(absDir) {
  const gitignore = safeRead(path.join(absDir, '.gitignore'));
  if (!gitignore) return false;
  const lines = gitignore
    .split('\n')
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

function deriveTracesFromSubharnesses(subharnesses) {
  const realTraces = [];
  const initTraces = [];
  for (const s of subharnesses) {
    const realEntries = (s.memory || []).filter((m) => m.task && m.task !== 'subharness-init');
    const picks = realEntries.length ? realEntries.slice(-2).reverse() : (s.memory || []).slice(-1);
    for (let idx = 0; idx < picks.length; idx++) {
      const m = picks[idx];
      const trace = {
        id: `trace-${s.department}-${m.timestamp || idx}`,
        title: m.task,
        department: s.department,
        agent: m.agentId || s.department,
        status: m.outcome || 'pass',
        wall: `${s.readOnlyOnCode ? 'Read-Only on Code' : 'Code Write Scoped'} · Allowed: ${(s.allowedPaths || []).slice(0, 2).join(', ') || 'scoped'} · Denied: .env*`,
        memoryTier: s.department === 'compliance' ? 'tier1' : 'tier2',
        summary: m.lesson || m.metricDelta || 'Outcome logged to department memory.jsonl.',
      };
      if (m.task === 'subharness-init') initTraces.push(trace);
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
    .split('\n')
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
  { outputPath = null, repoName = null, writeFile = true } = {}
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

  // Graph, failure log, and progress ledger metadata
  const graph = safeJson(path.join(absDir, '.harness', 'graph.json'));
  const failures = parseJsonl(safeRead(path.join(absDir, '.harness', 'failure-log.jsonl')));
  const progress = inspectProgressLedger(absDir);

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
        memory: parseJsonl(memRaw),
      });
    }
  }

  const traces = deriveTracesFromSubharnesses(subharnesses);
  const snapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    repoName: repoName || path.basename(absDir),
    sourceMode: 'snapshot',
    maturityLevel: audit.maturityLevel,
    maturityScore: audit.score,
    hasStopHook,
    denyRuleCount,
    nativeAgents,
    tier3Presence: {
      operatorLocalPresent,
      operatorLocalGitignored,
      note: 'Presence & .gitignore verified only — private Tier 3 contents are NEVER read or exported.',
    },
    progress,
    graph,
    subharnesses,
    failures,
    traces,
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
    bytes: Buffer.byteLength(serialized, 'utf8'),
    snapshotGitignored,
    summary: {
      repoName: snapshot.repoName,
      maturityLevel: snapshot.maturityLevel,
      maturityScore: snapshot.maturityScore,
      subharnessCount: subharnesses.length,
      nativeAgentCount: nativeAgents.length,
      failureCount: failures.length,
      traceCount: traces.length,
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
    `HarnessKit HUD Snapshot Exported (${res.bytes} bytes)`,
    ``,
    `- File: ${relOut} (${giNote})`,
    `- Repo: ${s.repoName} | Level ${s.maturityLevel} (${s.maturityScore}/100)`,
    `- Captured: ${s.subharnessCount} sub-harness(es), ${s.nativeAgentCount} native agent(s), ${s.failureCount} failure gate(s), ${s.traceCount} trace(s)`,
    `- Tier-3 Privacy: .harness/operator.local.json ${t3Status}`,
    ``,
    `Next: Open HarnessKit HUD (https://jsearsy.github.io/hypnotic-assembly-docs/harness-hud/) and drag ${relOut} onto "Import Snapshot (.json)".`,
  ];
  return lines.join('\n') + '\n';
}
