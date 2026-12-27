import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  TIMELINE_REL_PATH,
  detectSecretViolations,
  initTimeline,
  listTimelineEvents,
  logTimelineEvent,
  readSafeTimelineEvents,
  verifyTimeline,
} from '../src/timeline.mjs';
import { exportHudSnapshot } from '../src/snapshot.mjs';
import { upgradeRepo } from '../src/scaffold.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/harnesskit.mjs');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-timeline-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'timeline-demo', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
  );
  return dir;
}

function runCli(args, cwd) {
  return spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8' });
}

test('timeline init creates ledger and never overwrites existing entries', () => {
  const dir = makeTempRepo();
  try {
    const first = initTimeline(dir);
    assert.equal(first.created, true);
    assert.equal(first.existingCount, 0);
    assert.ok(fs.existsSync(path.join(dir, TIMELINE_REL_PATH)));

    logTimelineEvent(dir, {
      type: 'question',
      from: 'founder',
      to: ['ceo'],
      threadId: 'thr-alpha',
      threadTitle: 'Alpha Thread',
      title: 'Evaluate harness architecture',
      summary: 'Founder asked CEO to review harness maturity.',
      ts: '2026-12-26T22:00:00.000Z',
    });

    const second = initTimeline(dir);
    assert.equal(second.created, false);
    assert.equal(second.existingCount, 1);

    // CLI init is also non-destructive
    const cliOut = execFileSync('node', [BIN, 'timeline', 'init', dir, '--json'], { encoding: 'utf8' });
    const parsed = JSON.parse(cliOut);
    assert.equal(parsed.created, false);
    assert.equal(parsed.existingCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('timeline log, list, and verify support monotonic IDs, causal parentId links, filters, and CLI flags', () => {
  const dir = makeTempRepo();
  try {
    initTimeline(dir);

    // Log evt-001 via CLI with metrics & explicit timestamp
    const log1 = runCli(
      [
        'timeline',
        'log',
        dir,
        '--type',
        'question',
        '--from',
        'founder',
        '--to',
        'ceo,cpo',
        '--thread',
        'thr-launch',
        '--thread-title',
        'Launch Readiness',
        '--title',
        'Verify clean environment before launch',
        '--summary',
        'Check production environment readiness and compliance gates before release.',
        '--artifact',
        'docs/executive/decisions/INDEX.md',
        '--metrics',
        '{"budgetSpent":131,"suites":12,"maturityLevel":7}',
        '--ts',
        '2026-12-26T22:15:00.000Z',
      ],
      dir
    );
    assert.equal(log1.status, 0, log1.stderr);
    const res1 = JSON.parse(log1.stdout);
    assert.equal(res1.event.id, 'evt-001');
    assert.deepEqual(res1.event.to, ['ceo', 'cpo']);
    assert.equal(res1.event.parentId, null);
    assert.equal(res1.event.metrics.maturityLevel, 7);

    // Log evt-002 with causal --parent evt-001, inheriting threadTitle and auto-assigning current ISO ts
    const log2 = runCli(
      [
        'timeline',
        'log',
        dir,
        '--type',
        'vault_commit',
        '--from',
        'cco',
        '--to',
        'vault_tier1',
        '--parent',
        'evt-001',
        '--thread',
        'thr-launch',
        '--title',
        'Commit verified launch checklist to Tier-1 vault',
        '--summary',
        'All preflight compliance checks passed and were sealed in the Tier-1 vault.',
        '--vault-tier',
        'tier1',
      ],
      dir
    );
    assert.equal(log2.status, 0, log2.stderr);
    const res2 = JSON.parse(log2.stdout);
    assert.equal(res2.event.id, 'evt-002');
    assert.equal(res2.event.parentId, 'evt-001');
    assert.equal(res2.event.threadTitle, 'Launch Readiness');
    assert.equal(res2.event.vaultTier, 'tier1');
    assert.ok(!Number.isNaN(Date.parse(res2.event.ts)));

    // List all events (text & json)
    const listText = execFileSync('node', [BIN, 'timeline', 'list', dir], { encoding: 'utf8' });
    assert.match(listText, /evt-001/);
    assert.match(listText, /evt-002.*<- evt-001 \[tier1\]/);

    const listFilteredType = JSON.parse(
      execFileSync('node', [BIN, 'timeline', 'list', dir, '--type', 'vault_commit', '--json'], {
        encoding: 'utf8',
      })
    );
    assert.equal(listFilteredType.totalCount, 2);
    assert.equal(listFilteredType.count, 1);
    assert.equal(listFilteredType.events[0].id, 'evt-002');

    const listFilteredThread = listTimelineEvents(dir, { threadId: 'thr-nonexistent' });
    assert.equal(listFilteredThread.count, 0);

    // Verify passes cleanly
    const verifyRes = runCli(['timeline', 'verify', dir, '--json'], dir);
    assert.equal(verifyRes.status, 0, verifyRes.stderr);
    const parsedVerify = JSON.parse(verifyRes.stdout);
    assert.equal(parsedVerify.valid, true);
    assert.equal(parsedVerify.eventCount, 2);
    assert.equal(parsedVerify.secretViolationCount, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('timeline rejects invalid parentId, non-monotonic ts, invalid type, and oversized titles', () => {
  const dir = makeTempRepo();
  try {
    initTimeline(dir);
    logTimelineEvent(dir, {
      type: 'question',
      from: 'founder',
      to: ['ceo'],
      threadId: 'thr-check',
      title: 'Root event',
      summary: 'Initial root event.',
      ts: '2026-12-27T01:00:00.000Z',
    });

    // Reject unknown parentId
    assert.throws(
      () =>
        logTimelineEvent(dir, {
          type: 'research',
          from: 'ceo',
          to: ['cpo'],
          parentId: 'evt-999',
          threadId: 'thr-check',
          title: 'Bad parent reference',
          summary: 'Should reject missing parentId.',
          ts: '2026-12-27T01:05:00.000Z',
        }),
      /Unknown or non-causal parentId/
    );

    // Reject non-monotonic timestamp
    assert.throws(
      () =>
        logTimelineEvent(dir, {
          type: 'research',
          from: 'ceo',
          to: ['cpo'],
          parentId: 'evt-001',
          threadId: 'thr-check',
          title: 'Backwards timestamp',
          summary: 'Should reject earlier timestamp.',
          ts: '2026-12-27T00:55:00.000Z',
        }),
      /Non-monotonic timestamp/
    );

    // Reject invalid type via CLI
    const badType = runCli(
      [
        'timeline',
        'log',
        dir,
        '--type',
        'invalid_type',
        '--from',
        'ceo',
        '--to',
        'cpo',
        '--title',
        'Bad type',
        '--summary',
        'Should fail.',
      ],
      dir
    );
    assert.notEqual(badType.status, 0);

    // Reject title > 72 chars
    assert.throws(
      () =>
        logTimelineEvent(dir, {
          type: 'research',
          from: 'ceo',
          to: ['cpo'],
          parentId: 'evt-001',
          threadId: 'thr-check',
          title: 'X'.repeat(73),
          summary: 'Title too long.',
          ts: '2026-12-27T01:10:00.000Z',
        }),
      /exceeds 72 characters/
    );

    // Hand-corrupt JSONL with forward parentId & bad JSON -> verify fails non-zero
    const filePath = path.join(dir, TIMELINE_REL_PATH);
    fs.appendFileSync(
      filePath,
      JSON.stringify({
        id: 'evt-002',
        ts: '2026-12-27T00:30:00.000Z',
        type: 'decision',
        from: 'founder',
        to: ['ceo'],
        parentId: 'evt-003',
        threadId: 'thr-check',
        threadTitle: 'Check',
        title: 'Out of order event',
        summary: 'Violates monotonicity and parentId causality.',
        artifact: null,
        vaultTier: null,
        metrics: null,
      }) + '\n{not-valid-json\n'
    );

    const verifyFail = runCli(['timeline', 'verify', dir, '--json'], dir);
    assert.notEqual(verifyFail.status, 0);
    const report = JSON.parse(verifyFail.stdout);
    assert.equal(report.valid, false);
    assert.ok(report.errors.some((e) => /Non-monotonic timestamp/.test(e)));
    assert.ok(report.errors.some((e) => /Unknown or non-causal parentId/.test(e)));
    assert.ok(report.errors.some((e) => /Invalid JSON/.test(e)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Strict Tier-3 & Secret Firewall blocks .env, operator.local.json, and API tokens in log & verify', () => {
  const dir = makeTempRepo();
  try {
    initTimeline(dir);

    const blockedPayloads = [
      { label: '.env artifact', artifact: '.env.production', summary: 'Checked config' },
      { label: '.env prose', artifact: null, summary: 'Loaded credentials from .env file' },
      { label: 'Tier-3 operator.local.json', artifact: '.harness/operator.local.json', summary: 'Personal prefs' },
      { label: 'GitHub PAT', artifact: null, summary: 'Used token ghp_abc123456789xyz for push' },
      { label: 'Apify token', artifact: null, summary: 'Actor auth apify_api_SecretValue99' },
      { label: 'Stripe live key', artifact: null, summary: 'Key sk_live_51RealSecretKey' },
      { label: 'Atlassian token', artifact: null, summary: 'Header ATATT3xFfGF0secretToken' },
      { label: 'Bearer token', artifact: null, summary: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9' },
      { label: 'Inline credential', artifact: null, summary: 'APIFY_TOKEN=secret12345' },
    ];

    for (const payload of blockedPayloads) {
      const cliArgs = [
        'timeline',
        'log',
        dir,
        '--type',
        'audit',
        '--from',
        'cco',
        '--to',
        'ceo',
        '--thread',
        'thr-sec',
        '--title',
        `Test ${payload.label}`,
        '--summary',
        payload.summary,
      ];
      if (payload.artifact) cliArgs.push('--artifact', payload.artifact);

      const res = runCli(cliArgs, dir);
      assert.notEqual(res.status, 0, `Expected rejection for ${payload.label}`);
      assert.match(res.stderr, /SECRET\/TIER-3 VIOLATION/);
    }

    // Confirm ZERO lines were written to the timeline
    assert.equal(listTimelineEvents(dir).totalCount, 0);

    // Ensure normal English words like "environment" do NOT trigger false positives
    assert.equal(
      detectSecretViolations({ summary: 'Verified production environment and local zero-egress setup.' }).length,
      0
    );

    // Hand-inject a secret into the JSONL -> verify MUST catch it and exit non-zero
    fs.writeFileSync(
      path.join(dir, TIMELINE_REL_PATH),
      JSON.stringify({
        id: 'evt-001',
        ts: '2026-12-27T01:00:00.000Z',
        type: 'audit',
        from: 'cco',
        to: ['ceo'],
        parentId: null,
        threadId: 'thr-sec',
        threadTitle: 'Security',
        title: 'Injected leak',
        summary: 'Accidentally pasted ATATT3xLeakedToken123',
        artifact: null,
        vaultTier: null,
        metrics: null,
      }) + '\n'
    );

    const verified = verifyTimeline(dir);
    assert.equal(verified.valid, false);
    assert.equal(verified.secretViolationCount, 1);
    assert.equal(verified.secretViolations[0].rule, 'ATLASSIAN_TOKEN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('harnesskit snapshot embeds valid non-secret timeline events and timelineCount, filtering out secret leaks', () => {
  const dir = makeTempRepo();
  try {
    upgradeRepo(dir, { tier: 'org' });

    // Before timeline file exists: snapshot cleanly emits timeline: [], timelineCount: 0
    const beforeSnap = exportHudSnapshot(dir, { writeFile: false });
    assert.deepEqual(beforeSnap.snapshot.timeline, []);
    assert.equal(beforeSnap.snapshot.timelineCount, 0);

    // Log 2 valid events
    initTimeline(dir);
    logTimelineEvent(dir, {
      type: 'question',
      from: 'founder',
      to: ['ceo', 'cto'],
      threadId: 'thr-snap',
      threadTitle: 'Snapshot Integration',
      title: 'Wire timeline into HUD snapshot',
      summary: 'Include verified timeline events in hud-snapshot.json.',
      metrics: { suites: 12, maturityLevel: 7 },
      ts: '2026-12-27T02:00:00.000Z',
    });
    logTimelineEvent(dir, {
      type: 'execution',
      from: 'cto',
      to: ['vault_tier1'],
      parentId: 'evt-001',
      threadId: 'thr-snap',
      title: 'Shipped timeline snapshot export',
      summary: 'Snapshot exporter now bundles timeline array and timelineCount.',
      vaultTier: 'tier1',
      metrics: { suites: 12, maturityLevel: 7 },
      ts: '2026-12-27T02:05:00.000Z',
    });

    // Manually append a secret-tainted event to ensure snapshot NEVER exports it
    const SECRET_SENTINEL = 'ghp_SnapshotMustNeverLeakThisToken999';
    fs.appendFileSync(
      path.join(dir, TIMELINE_REL_PATH),
      JSON.stringify({
        id: 'evt-003',
        ts: '2026-12-27T02:06:00.000Z',
        type: 'audit',
        from: 'cco',
        to: ['ceo'],
        parentId: 'evt-002',
        threadId: 'thr-snap',
        threadTitle: 'Snapshot Integration',
        title: 'Secret leak attempt',
        summary: `Leaked ${SECRET_SENTINEL}`,
        artifact: null,
        vaultTier: null,
        metrics: null,
      }) + '\n'
    );

    const safeEvents = readSafeTimelineEvents(dir);
    assert.equal(safeEvents.length, 2);

    const res = exportHudSnapshot(dir);
    assert.equal(res.summary.timelineCount, 2);
    assert.equal(res.snapshot.timelineCount, 2);
    assert.equal(res.snapshot.timeline.length, 2);
    assert.equal(res.snapshot.timeline[0].id, 'evt-001');
    assert.equal(res.snapshot.timeline[1].parentId, 'evt-001');

    const rawFile = fs.readFileSync(res.outputPath, 'utf8');
    assert.equal(rawFile.includes(SECRET_SENTINEL), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
