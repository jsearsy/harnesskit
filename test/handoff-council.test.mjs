import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { scaffoldSubharnesses } from '../src/subharness.mjs';
import { applyHandoffRequests, parseHandoffPayload } from '../src/handoff.mjs';
import { lintCouncilDirectory } from '../src/council-lint.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/harnesskit.mjs');

function makeTempRepo({ withSubharnesses = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-handoff-council-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'handoff-council-demo', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
  );
  if (withSubharnesses) {
    scaffoldSubharnesses(dir, { preset: 'c-suite' });
  }
  return dir;
}

function runCli(args, cwd, { input = undefined } = {}) {
  return spawnSync('node', [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    input,
  });
}

function readMemoryLines(repoDir, dept) {
  const memPath = path.join(repoDir, '.harness', 'subharnesses', dept, 'memory.jsonl');
  return fs
    .readFileSync(memPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

// ---------------------------------------------------------------------------
// 1. harnesskit handoff apply
// ---------------------------------------------------------------------------

test('handoff apply appends valid requests via --json, --file, and stdin (-), supporting flat & nested shapes', () => {
  const dir = makeTempRepo({ withSubharnesses: true });
  try {
    // A. Inline --json with flat HANDOFF_WRITE_REQUEST
    const flatReq = {
      department: 'finance',
      task: 'Wave 3 CFO Pricing & Margin Red-Team',
      outcome: 'pass',
      metricDelta: '5 pricing drifts reconciled',
      lesson: 'Standardize Paddle MoR (5% + $0.50) across all non-Atlassian SKUs',
      nextRule: 'Require pricing_truth.json before Wave 2 synthesis',
      agentId: 'cfo',
      delegatedBy: 'coordinator',
      timestamp: '2026-12-27T13:05:00.000Z',
    };
    const resJson = runCli(['handoff', 'apply', dir, '--json', JSON.stringify(flatReq)], dir);
    assert.equal(resJson.status, 0, resJson.stderr);
    const parsedJson = JSON.parse(resJson.stdout);
    assert.equal(parsedJson.applied, true);
    assert.equal(parsedJson.appliedCount, 1);
    assert.deepEqual(parsedJson.departments, ['finance']);
    assert.equal(parsedJson.records[0].recorded.timestamp, '2026-12-27T13:05:00.000Z');
    assert.equal(parsedJson.records[0].recorded.agentId, 'cfo');
    assert.equal(parsedJson.records[0].recorded.delegatedBy, 'coordinator');

    // B. --file with JSON array containing both nested memoryEntry (native agent shape) and flat shape
    const batchFile = path.join(dir, 'handoff-batch.json');
    fs.writeFileSync(
      batchFile,
      JSON.stringify(
        [
          {
            type: 'HANDOFF_WRITE_REQUEST',
            department: 'compliance',
            agentId: 'cco',
            delegatedBy: 'coordinator',
            memoryEntry: {
              task: 'Wave 3B CCO Regulatory Red-Team',
              outcome: 'pass',
              metricDelta: '8 pre-launch drifts caught',
              lesson: 'Automated council-lint catches stale statutes in <1s',
              nextRule: 'Run harnesskit council-lint before every Board Packet commit',
            },
          },
          {
            department: 'ceo',
            task: 'Package CDR-20261227-006 Board Proposal',
            outcome: 'pass',
            metricDelta: '$0 spend authorized',
            lesson: 'Keep Coordinator receipts <= 8 lines',
            nextRule: 'Route read-only write-backs via handoff apply',
          },
        ],
        null,
        2
      )
    );
    const resFile = runCli(['handoff', 'apply', dir, '--file', batchFile], dir);
    assert.equal(resFile.status, 0, resFile.stderr);
    const parsedFile = JSON.parse(resFile.stdout);
    assert.equal(parsedFile.appliedCount, 2);
    assert.deepEqual(parsedFile.departments, ['compliance', 'ceo']);

    // C. stdin (-) with markdown prose wrapping a fenced ```json``` HANDOFF_WRITE_REQUEST
    const mdReport = [
      '## CCO Sign-Off Receipt',
      'All checks passed. Persist via Coordinator:',
      '```json',
      JSON.stringify({
        type: 'HANDOFF_WRITE_REQUEST',
        department: 'compliance',
        task: 'Verify zero-egress privacy posture',
        outcome: 'pass',
        metricDelta: '0 egress leaks',
        lesson: 'Zero-egress boundary verified offline',
        nextRule: 'Re-run public leak scan on every release',
        agentId: 'cco',
        delegatedBy: 'coordinator',
      }),
      '```',
    ].join('\n');
    const resStdin = runCli(['handoff', 'apply', dir, '-'], dir, { input: mdReport });
    assert.equal(resStdin.status, 0, resStdin.stderr);
    const parsedStdin = JSON.parse(resStdin.stdout);
    assert.equal(parsedStdin.appliedCount, 1);
    assert.equal(parsedStdin.records[0].department, 'compliance');

    // Verify JSONL contents on disk (1 init entry + appended entries)
    const finMem = readMemoryLines(dir, 'finance');
    assert.equal(finMem.length, 2);
    assert.equal(finMem[1].task, 'Wave 3 CFO Pricing & Margin Red-Team');
    assert.equal(finMem[1].agentId, 'cfo');

    const ccoMem = readMemoryLines(dir, 'compliance');
    assert.equal(ccoMem.length, 3);
    assert.equal(ccoMem[1].task, 'Wave 3B CCO Regulatory Red-Team');
    assert.equal(ccoMem[2].task, 'Verify zero-egress privacy posture');

    const ceoMem = readMemoryLines(dir, 'ceo');
    assert.equal(ceoMem.length, 2);
    assert.equal(ceoMem[1].task, 'Package CDR-20261227-006 Board Proposal');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handoff apply enforces Tier-3 & Secret Firewall atomically (0 partial writes on rejection)', () => {
  const dir = makeTempRepo({ withSubharnesses: true });
  try {
    const blockedCases = [
      { label: '.env reference', lesson: 'Read credentials from .env.local during audit' },
      { label: 'Tier-3 operator.local.json', lesson: 'Copied .harness/operator.local.json settings' },
      { label: 'GitHub PAT', lesson: 'Token ghp_SecretTokenValue123456' },
      { label: 'Apify token', nextRule: 'Never expose apify_api_SecretActorKey99' },
      { label: 'Stripe live key', metricDelta: 'sk_live_51SecretStripeKey' },
      { label: 'Atlassian token', task: 'Rotated ATATT3xSecretJiraToken' },
      { label: 'Bearer auth', lesson: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9' },
      { label: 'Inline credential', lesson: 'FORGE_API_TOKEN=supersecret123' },
    ];

    for (const c of blockedCases) {
      const payload = {
        department: 'compliance',
        task: c.task || `Secret firewall test: ${c.label}`,
        outcome: 'pass',
        metricDelta: c.metricDelta || '',
        lesson: c.lesson || 'Clean lesson',
        nextRule: c.nextRule || 'Clean rule',
      };
      const res = runCli(['handoff', 'apply', dir, '--json', JSON.stringify(payload)], dir);
      assert.notEqual(res.status, 0, `Expected rejection for ${c.label}`);
      assert.match(res.stderr, /SECRET\/TIER-3 VIOLATION/);
    }

    // Batch atomicity: item 1 is valid, item 2 contains a secret -> NEITHER should be appended!
    const atomicBatch = [
      {
        department: 'finance',
        task: 'Valid first item in batch',
        outcome: 'pass',
        lesson: 'Clean entry',
      },
      {
        department: 'compliance',
        task: 'Tainted second item in batch',
        outcome: 'pass',
        lesson: 'Accidentally referenced operator.local.json',
      },
    ];
    assert.throws(
      () => applyHandoffRequests(dir, atomicBatch),
      /SECRET\/TIER-3 VIOLATION \[TIER3_OPERATOR_LOCAL\]/
    );

    // Confirm ZERO new entries written to either finance or compliance (only initial subharness-init remains)
    assert.equal(readMemoryLines(dir, 'finance').length, 1);
    assert.equal(readMemoryLines(dir, 'compliance').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handoff apply rejects unknown departments, path traversal, invalid outcomes, and malformed JSON', () => {
  const dir = makeTempRepo({ withSubharnesses: true });
  try {
    // Unknown department not present in .harness/subharnesses/<dept>/
    const unknownRes = runCli(
      [
        'handoff',
        'apply',
        dir,
        '--json',
        JSON.stringify({
          department: 'legal-phantom',
          task: 'Should be rejected',
          outcome: 'pass',
        }),
      ],
      dir
    );
    assert.notEqual(unknownRes.status, 0);
    assert.match(unknownRes.stderr, /Unknown department "legal-phantom"/);
    assert.equal(
      fs.existsSync(path.join(dir, '.harness', 'subharnesses', 'legal-phantom')),
      false,
      'Must NEVER auto-create unknown department directory'
    );

    // Path traversal attempt
    assert.throws(
      () =>
        applyHandoffRequests(dir, {
          department: '../finance',
          task: 'Traversal attempt',
          outcome: 'pass',
        }),
      /Invalid or missing department/
    );

    // Invalid outcome
    assert.throws(
      () =>
        applyHandoffRequests(dir, {
          department: 'finance',
          task: 'Bad outcome test',
          outcome: 'shipped',
        }),
      /Invalid outcome/
    );

    // Malformed JSON via stdin
    const badJson = runCli(['handoff', 'apply', dir, '-'], dir, { input: '{broken-json' });
    assert.notEqual(badJson.status, 0);
    assert.match(badJson.stderr, /Failed to parse HANDOFF_WRITE_REQUEST JSON/);

    // JSONL parsing works directly
    const jsonlItems = parseHandoffPayload(
      `${JSON.stringify({ department: 'finance', task: 'T1', outcome: 'pass' })}\n${JSON.stringify({ department: 'compliance', task: 'T2', outcome: 'blocked' })}\n`
    );
    assert.equal(jsonlItems.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. harnesskit council-lint
// ---------------------------------------------------------------------------

test('council-lint passes cleanly on compliant council memos and qualified statute citations', () => {
  const dir = makeTempRepo();
  try {
    const councilDir = path.join(dir, 'docs', 'council');
    fs.mkdirSync(councilDir, { recursive: true });
    fs.writeFileSync(
      path.join(councilDir, 'clean_memo.md'),
      [
        '# Clean Executive Council Brief',
        '',
        '- Architecture is SOC 2 aligned and evidence-ready (not SOC 2 Certified yet).',
        '- Colorado SB 24-205 was repealed May 14, 2026 and replaced by SB 26-189.',
        '- Standardized checkout on Paddle MoR ahead of the Lemon Squeezy Mar 31, 2027 shutdown.',
        '- Note: the FCC 1-to-1 consent rule was vacated Jan 24, 2025 in IMC v. FCC.',
        '- Never claim "Guarantees §7216" or "IRS bans all cloud AI" in marketing copy.',
      ].join('\n')
    );

    const res = runCli(['council-lint', councilDir, '--json'], dir);
    assert.equal(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.equal(report.status, 'PASS');
    assert.equal(report.valid, true);
    assert.equal(report.filesScanned, 1);
    assert.equal(report.errorCount, 0);
    assert.equal(report.warningCount, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('council-lint hard-fails on forbidden pre-approval/regulatory overclaims and supports .harness/claims-blocklist.json override', () => {
  const dir = makeTempRepo();
  try {
    const councilDir = path.join(dir, 'docs', 'council');
    fs.mkdirSync(councilDir, { recursive: true });
    fs.writeFileSync(
      path.join(councilDir, 'overclaims.md'),
      [
        '# Draft Launch Copy',
        'Our workspace app is SOC 2 Certified and ISO 42001 Certified out of the box.',
        'TaxSafe Local Guarantees §7216 compliance with 0 Identifiers Exposed.',
        'Because the IRS bans all cloud AI, firms must switch today.',
        'Clients save $50,000 guaranteed in week one.',
      ].join('\n')
    );

    // First verify built-in 5 overclaims fail non-zero
    const resDefault = runCli(['council-lint', councilDir, '--json'], dir);
    assert.notEqual(resDefault.status, 0);
    const reportDefault = JSON.parse(resDefault.stdout);
    assert.equal(reportDefault.status, 'FAIL');
    assert.equal(reportDefault.valid, false);
    const ruleIds = new Set(reportDefault.errors.map((e) => e.rule));
    assert.ok(ruleIds.has('FORBIDDEN_SOC2_CERTIFIED'));
    assert.ok(ruleIds.has('FORBIDDEN_ISO42001_CERTIFIED'));
    assert.ok(ruleIds.has('FORBIDDEN_GUARANTEES_7216'));
    assert.ok(ruleIds.has('FORBIDDEN_ZERO_IDENTIFIERS_EXPOSED'));
    assert.ok(ruleIds.has('FORBIDDEN_IRS_BANS_CLOUD_AI'));
    assert.equal(reportDefault.errorCount, 5);

    // Now add .harness/claims-blocklist.json at repo root and verify auto-discovery adds custom rule
    fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.harness', 'claims-blocklist.json'),
      JSON.stringify(
        {
          mode: 'merge',
          forbiddenClaims: [
            {
              id: 'CUSTOM_SAVINGS_GUARANTEE',
              pattern: 'save \\$[0-9,]+ guaranteed',
              severity: 'error',
              message: 'Unsubstantiated dollar-savings guarantee violates FTC Section 5.',
            },
          ],
        },
        null,
        2
      )
    );

    const reportOverride = lintCouncilDirectory(councilDir);
    assert.equal(reportOverride.valid, false);
    assert.ok(reportOverride.blocklistPath.endsWith(path.join('.harness', 'claims-blocklist.json')));
    assert.equal(reportOverride.errorCount, 6);
    assert.ok(reportOverride.errors.some((e) => e.rule === 'CUSTOM_SAVINGS_GUARANTEE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('council-lint catches stale statutes & deprecated payment rails without supersession context', () => {
  const dir = makeTempRepo();
  try {
    const councilDir = path.join(dir, 'docs', 'council');
    fs.mkdirSync(councilDir, { recursive: true });
    fs.writeFileSync(
      path.join(councilDir, 'stale_citations.md'),
      [
        '# Stale Draft',
        '- Build an impact-assessment pack for Colorado SB 24-205 right now.',
        '- Route direct checkout through Lemon Squeezy for 2027 subscriptions.',
        '- SMS outreach must obey the FCC 1-to-1 TCPA consent mandate.',
      ].join('\n')
    );

    // Default mode: returns WARN with exit 0 (non-hard warnings)
    const resWarn = runCli(['council-lint', councilDir, '--json'], dir);
    assert.equal(resWarn.status, 0, resWarn.stderr);
    const reportWarn = JSON.parse(resWarn.stdout);
    assert.equal(reportWarn.status, 'WARN');
    assert.equal(reportWarn.valid, true);
    assert.equal(reportWarn.errorCount, 0);
    assert.equal(reportWarn.warningCount, 3);
    const warnRules = new Set(reportWarn.warnings.map((w) => w.rule));
    assert.ok(warnRules.has('STALE_STATUTE_SB24_205'));
    assert.ok(warnRules.has('STALE_RAIL_LEMON_SQUEEZY'));
    assert.ok(warnRules.has('STALE_STATUTE_FCC_1TO1'));

    // --strict promotes warnings to non-zero FAIL
    const resStrict = runCli(['council-lint', councilDir, '--strict'], dir);
    assert.notEqual(resStrict.status, 0);
    assert.match(resStrict.stdout, /HarnessKit Council Lint: FAIL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('council-lint --public catches built-in PII/Tier-3/secret leaks and custom blocklist publicLeaks', () => {
  const dir = makeTempRepo();
  try {
    const publicDir = path.join(dir, 'public-docs');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.harness', 'claims-blocklist.json'),
      JSON.stringify({
        mode: 'merge',
        publicLeaks: [
          {
            id: 'PUBLIC_LEAK_CUSTOM_REPO',
            pattern: '\\bacme-private-repo\\b',
            flags: 'i',
            severity: 'error',
            message: 'Private repository name leaked in --public document.',
          },
          {
            id: 'PUBLIC_LEAK_CUSTOM_TICKET',
            pattern: '\\bACME-\\d+\\b',
            severity: 'error',
            message: 'Internal ticket ID leaked in --public document.',
          },
        ],
      }, null, 2)
    );
    fs.writeFileSync(
      path.join(publicDir, 'README.md'),
      [
        '# Public Launch Guide',
        'Synced from acme-private-repo under ticket ACME-108.',
        'Local file: .harness/operator.local.json',
        'Contact founder at founder.private@gmail.com for questions.',
      ].join('\n')
    );

    // Internal mode does NOT flag internal identifiers
    const resInternal = runCli(['council-lint', publicDir, '--json'], dir);
    assert.equal(resInternal.status, 0, resInternal.stderr);
    assert.equal(JSON.parse(resInternal.stdout).status, 'PASS');

    // --public mode hard-fails (exit 1) on every leak category
    const resPublic = runCli(['council-lint', publicDir, '--public', '--json'], dir);
    assert.notEqual(resPublic.status, 0);
    const reportPublic = JSON.parse(resPublic.stdout);
    assert.equal(reportPublic.status, 'FAIL');
    assert.equal(reportPublic.valid, false);
    assert.equal(reportPublic.publicMode, true);
    const leakRules = new Set(reportPublic.errors.map((e) => e.rule));
    assert.ok(leakRules.has('PUBLIC_LEAK_CUSTOM_REPO'));
    assert.ok(leakRules.has('PUBLIC_LEAK_CUSTOM_TICKET'));
    assert.ok(leakRules.has('PUBLIC_LEAK_TIER3_LOCAL'));
    assert.ok(leakRules.has('PUBLIC_LEAK_PERSONAL_GMAIL'));
    assert.equal(reportPublic.errorCount, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
