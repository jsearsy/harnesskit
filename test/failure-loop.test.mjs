import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  appendFailureRecord,
  auditFailureLog,
  formatFailureAudit,
  promoteFailureRecord,
} from '../src/failure-loop.mjs';
import { recordLoopIteration } from '../src/convergence.mjs';
import { quickstartRepo } from '../src/scaffold.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, '../bin/harnesskit.mjs');

function makeTempDir(prefix = 'harnesskit-failure-loop-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('appendFailureRecord generates monotonic IDs, enforces schema and blocks secrets via Secret Firewall', () => {
  const dir = makeTempDir();
  try {
    const r1 = appendFailureRecord(dir, {
      category: 'apify',
      layer: 'tooling',
      issue: 'Apify secret input property set a default value and failed cloud build',
      fix: 'Enforced APIFY_SECRET_PROP_HAS_DEFAULT in ShipCheck apify scanner',
      status: 'promoted',
      promotedRuleId: 'APIFY_SECRET_PROP_HAS_DEFAULT',
    });
    assert.equal(r1.record.id, 'fail-001');
    assert.equal(r1.record.status, 'promoted');
    assert.equal(r1.record.promotedRuleId, 'APIFY_SECRET_PROP_HAS_DEFAULT');
    assert.equal(r1.total, 1);

    const r2 = appendFailureRecord(dir, {
      category: 'security',
      layer: 'harness',
      issue: 'High-entropy reportId tripped false-positive secret scan',
    });
    assert.equal(r2.record.id, 'fail-002');
    assert.equal(r2.record.status, 'open');
    assert.equal(r2.record.promotedRuleId, null);
    assert.equal(r2.record.fix, '');

    // Reject duplicate ID
    assert.throws(
      () =>
        appendFailureRecord(dir, {
          id: 'fail-001',
          issue: 'Duplicate ID attempt',
        }),
      /Duplicate failure record id/
    );

    // Reject status=promoted without promotedRuleId
    assert.throws(
      () =>
        appendFailureRecord(dir, {
          issue: 'Missing rule ID',
          status: 'promoted',
        }),
      /promotedRuleId/
    );

    // Secret Firewall blocks tokens & .env references
    assert.throws(
      () =>
        appendFailureRecord(dir, {
          issue: 'Leaked token apify_api_Secret1234567890 in output',
        }),
      /Secret Firewall rejected/
    );
    assert.throws(
      () =>
        appendFailureRecord(dir, {
          issue: 'Read .env.local directly',
        }),
      /Secret Firewall rejected/
    );
    assert.throws(
      () =>
        appendFailureRecord(dir, {
          issue: 'Used Authorization: Bearer eyJhbGciOiJIUzI1NiJ9',
        }),
      /Secret Firewall rejected/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditFailureLog handles legacy + v2 schemas, flags missing fixes and detects injected secrets', () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
    const logPath = path.join(dir, '.harness', 'failure-log.jsonl');
    // Seed 1 legacy record with fix
    fs.writeFileSync(
      logPath,
      JSON.stringify({
        timestamp: '2026-12-26T23:22:30Z',
        layer: 'harness',
        issue: 'Legacy harness drift',
        fix: 'Added root package.json test delegation',
      }) + '\n'
    );

    // Append 1 promoted v2 record and 1 open record lacking a fix
    appendFailureRecord(dir, {
      category: 'apify',
      layer: 'tooling',
      issue: 'Secret property had default',
      fix: 'Blocked via ShipCheck',
      status: 'promoted',
      promotedRuleId: 'APIFY_SECRET_PROP_HAS_DEFAULT',
    });
    appendFailureRecord(dir, {
      category: 'loop-breaker',
      layer: 'loop',
      issue: 'Stalled on flaky test',
      fix: '',
      status: 'open',
    });

    const audit = auditFailureLog(dir);
    assert.equal(audit.ok, true);
    assert.equal(audit.total, 3);
    assert.equal(audit.promoted, 1);
    assert.equal(audit.open, 2); // 1 legacy unpromoted + 1 explicit open
    assert.equal(audit.legacyCount, 1);
    assert.equal(audit.missingFix.length, 1);
    assert.equal(audit.missingFix[0].id, 'fail-003');
    assert.equal(audit.secretViolations.length, 0);

    const strictAudit = auditFailureLog(dir, { strict: true });
    assert.equal(strictAudit.ok, false);

    const formatted = formatFailureAudit(audit);
    assert.match(formatted, /Failure-Log Audit \(PASS\)/);
    assert.match(formatted, /Missing Fix: 1/);

    // Inject raw secret directly into file and confirm audit catches it
    fs.appendFileSync(
      logPath,
      JSON.stringify({
        id: 'fail-004',
        ts: '2026-12-27T14:00:00Z',
        category: 'security',
        layer: 'harness',
        issue: 'Accidentally wrote ghp_1234567890abcdef1234567890abcdef',
        fix: 'Rotate key',
        status: 'open',
        promotedRuleId: null,
      }) + '\n'
    );
    const leakedAudit = auditFailureLog(dir);
    assert.equal(leakedAudit.ok, false);
    assert.ok(leakedAudit.secretViolations.length >= 1);
    assert.equal(leakedAudit.secretViolations[0].ruleId, 'GITHUB_TOKEN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('promoteFailureRecord transitions an open record to promoted cleanly without corrupting other lines', () => {
  const dir = makeTempDir();
  try {
    const r1 = appendFailureRecord(dir, {
      category: 'security',
      layer: 'product',
      issue: 'TokenGuard reportId hex string tripped Shannon entropy scanner',
      fix: '',
      status: 'open',
    });
    const r2 = appendFailureRecord(dir, {
      category: 'ci',
      layer: 'harness',
      issue: 'Missing CI workflow',
      fix: 'Added verify-all.yml',
      status: 'open',
    });

    const promoted = promoteFailureRecord(dir, r1.record.id, 'TG_PROVENANCE_REPORT_ID_ALLOWLIST', {
      fix: 'Allowlisted /^tg-audit-[a-f0-9]{16}$/ for keyName === "reportId" in provenance.mjs',
    });
    assert.equal(promoted.record.status, 'promoted');
    assert.equal(promoted.record.promotedRuleId, 'TG_PROVENANCE_REPORT_ID_ALLOWLIST');
    assert.match(promoted.record.fix, /provenance\.mjs/);
    assert.equal(promoted.total, 2);

    const audit = auditFailureLog(dir);
    assert.equal(audit.ok, true);
    assert.equal(audit.total, 2);
    assert.equal(audit.promoted, 1);
    assert.equal(audit.open, 1);
    assert.equal(audit.missingFix.length, 0);

    // Promote second record so strict audit passes
    promoteFailureRecord(dir, r2.record.id, 'GH_ACTIONS_VERIFY_ALL');
    const strictPass = auditFailureLog(dir, { strict: true });
    assert.equal(strictPass.ok, true);

    assert.throws(
      () => promoteFailureRecord(dir, 'fail-999', 'RULE_X'),
      /not found/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recordLoopIteration and scaffolded verify-loop.mjs auto-log secret-scrubbed open failures on circuit-breaker trip', () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
    recordLoopIteration(dir, {
      command: 'npm test',
      exitCode: 1,
      output: 'Auth failed with apify_api_SuperSecret999',
      maxSameError: 2,
    });
    const tripped = recordLoopIteration(dir, {
      command: 'npm test',
      exitCode: 1,
      output: 'Auth failed with apify_api_SuperSecret999',
      maxSameError: 2,
    });
    assert.equal(tripped.status, 'stalled');
    assert.equal(tripped.circuitBreakerTripped, true);
    assert.equal(tripped.failureRecordId, 'fail-001');

    const audit = auditFailureLog(dir);
    assert.equal(audit.ok, true);
    assert.equal(audit.total, 1);
    assert.equal(audit.open, 1);
    assert.equal(audit.secretViolations.length, 0);

    const rawLog = fs.readFileSync(path.join(dir, '.harness/failure-log.jsonl'), 'utf8');
    assert.doesNotMatch(rawLog, /apify_api_SuperSecret999/);
    assert.match(rawLog, /\[REDACTED_APIFY_TOKEN\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Also test scaffolded .harness/verify-loop.mjs exiting 0 on circuit-breaker and writing failure-log.jsonl
  const repoDir = makeTempDir('harnesskit-vloop-');
  try {
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'failing-demo',
        scripts: { test: 'node -e "console.error(\'boom Bearer SecretTokenXYZ\'); process.exit(1)"' },
      })
    );
    quickstartRepo(repoDir);
    // Run with --claude-stop-adapter + HARNESS_MAX_SAME_ERROR=1 so first failure trips breaker and emits Stop-hook release (exit 0)
    execFileSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--log-failure'], {
      cwd: repoDir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '1' },
      stdio: 'pipe',
    });
    const logPath = path.join(repoDir, '.harness/failure-log.jsonl');
    assert.ok(fs.existsSync(logPath));
    const audit = auditFailureLog(repoDir);
    assert.equal(audit.ok, true);
    assert.equal(audit.total, 1);
    assert.equal(audit.open, 1);
    assert.equal(audit.secretViolations.length, 0);
    const content = fs.readFileSync(logPath, 'utf8');
    assert.doesNotMatch(content, /SecretTokenXYZ/);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('CLI `harnesskit failures log|promote|audit` works end-to-end', () => {
  const dir = makeTempDir();
  try {
    const loggedRaw = execFileSync(
      'node',
      [
        CLI,
        'failures',
        'log',
        dir,
        '--category',
        'apify',
        '--layer',
        'tooling',
        '--issue',
        'Standby URL used underscores instead of RFC-1123 hyphens',
        '--fix',
        'Normalized username.replace("_", "-") in deploy_via_api.py',
      ],
      { encoding: 'utf8' }
    );
    const logged = JSON.parse(loggedRaw);
    assert.equal(logged.record.id, 'fail-001');
    assert.equal(logged.record.status, 'open');

    const promotedRaw = execFileSync(
      'node',
      [
        CLI,
        'failures',
        'promote',
        dir,
        '--id',
        'fail-001',
        '--rule-id',
        'APIFY_STANDBY_RFC1123_URL',
      ],
      { encoding: 'utf8' }
    );
    const promoted = JSON.parse(promotedRaw);
    assert.equal(promoted.record.status, 'promoted');
    assert.equal(promoted.record.promotedRuleId, 'APIFY_STANDBY_RFC1123_URL');

    const auditRaw = execFileSync(
      'node',
      [CLI, 'failures', 'audit', dir, '--strict', '--json'],
      { encoding: 'utf8' }
    );
    const audit = JSON.parse(auditRaw);
    assert.equal(audit.ok, true);
    assert.equal(audit.total, 1);
    assert.equal(audit.promoted, 1);
    assert.equal(audit.open, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
