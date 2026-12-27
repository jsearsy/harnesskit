import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DENY_RULES,
  auditRepo,
  formatAuditSummary,
  formatProveReport,
  matchesDenyRule,
  proveRepo,
} from '../src/audit.mjs';
import { hashFailure, recordLoopIteration } from '../src/convergence.mjs';
import { minimalRepo, upgradeRepo } from '../src/scaffold.mjs';
import { READ_ONLY_TOOL_NAMES, handleJsonRpcMessage } from '../src/mcp-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin/harnesskit.mjs');

function makeTempDir(prefix = 'harnesskit-v200-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNodeRepo(prefix = 'harnesskit-v200-node-') {
  const dir = makeTempDir(prefix);
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'test/ok.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1 + 1, 2));\n`
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'v200-demo', scripts: { test: 'node --test' } }, null, 2)
  );
  return dir;
}

test('v2.0.0 Fix #1: Removing .slice(0, 600) lets progressive 10->9->8->7->6 TypeScript fixes after a 700-char header converge without false stall, while 3 identical failures still trip on attempt 3', () => {
  const longHeader = 'TSC_BUILD_HEADER ' + 'A'.repeat(700) + '\n';

  // 1. Direct convergence.mjs API test
  const apiDir = makeTempDir('v200-fix1-api-');
  try {
    const hashes = new Set();
    for (const remaining of [10, 9, 8, 7, 6]) {
      const output = `${longHeader}src/app.ts(42,5): error TS2322: Found ${remaining} errors in project.\n`;
      hashes.add(hashFailure('npm run typecheck', output));
      const res = recordLoopIteration(apiDir, {
        command: 'npm run typecheck',
        exitCode: 1,
        output,
        maxSameError: 3,
        maxIterations: 8,
      });
      assert.equal(res.circuitBreakerTripped, false, `Progressive fix (remaining=${remaining}) MUST NOT falsely trip stall breaker`);
      assert.equal(res.status, 'converging');
      assert.equal(res.exitCode, 2);
    }
    assert.equal(hashes.size, 5, 'Each progressive error count after a 700-char header must yield a unique hash');

    // Now simulate 3 truly identical failures after the same 700-char header -> trips on attempt 3
    const sameDir = makeTempDir('v200-fix1-same-');
    try {
      const sameOut = `${longHeader}src/app.ts(42,5): error TS2322: Found 6 errors in project.\n`;
      assert.equal(recordLoopIteration(sameDir, { command: 'npm run typecheck', exitCode: 1, output: sameOut, maxSameError: 3 }).circuitBreakerTripped, false);
      assert.equal(recordLoopIteration(sameDir, { command: 'npm run typecheck', exitCode: 1, output: sameOut, maxSameError: 3 }).circuitBreakerTripped, false);
      const third = recordLoopIteration(sameDir, { command: 'npm run typecheck', exitCode: 1, output: sameOut, maxSameError: 3 });
      assert.equal(third.circuitBreakerTripped, true);
      assert.equal(third.status, 'stalled');
    } finally {
      fs.rmSync(sameDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(apiDir, { recursive: true, force: true });
  }

  // 2. End-to-end live test on BOTH generated `.harness/verify-loop.mjs` AND `harnesskit verify-hook`
  const repoDir = makeNodeRepo('v200-fix1-live-');
  try {
    fs.writeFileSync(
      path.join(repoDir, 'progressive-tsc.mjs'),
      `import fs from 'node:fs';
const count = fs.readFileSync('err-count.txt', 'utf8').trim();
const header = 'TSC_BUILD_HEADER ' + 'B'.repeat(720);
console.error(header + '\\nsrc/index.ts(10,3): error TS2322: Found ' + count + ' errors.');
process.exit(1);
`
    );
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'tsc-prog', scripts: { test: 'node progressive-tsc.mjs' } }, null, 2)
    );
    minimalRepo(repoDir);

    // 5 progressive turns (10 -> 9 -> 8 -> 7 -> 6) MUST all return exit 2 (never falsely trip!)
    for (const count of [10, 9, 8, 7, 6]) {
      fs.writeFileSync(path.join(repoDir, 'err-count.txt'), String(count));
      const runLoop = spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--task-id', 'prog-loop'], {
        cwd: repoDir,
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '8' },
        encoding: 'utf8',
      });
      assert.equal(runLoop.status, 2, `verify-loop.mjs must keep retrying on progressive count=${count}, stderr:\n${runLoop.stderr}`);

      const runHook = spawnSync('node', [CLI, 'verify-hook', repoDir, '--claude-stop-adapter', '--task-id', 'prog-hook'], {
        cwd: repoDir,
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '8' },
        encoding: 'utf8',
      });
      assert.equal(runHook.status, 2, `verify-hook must keep retrying on progressive count=${count}, stderr:\n${runHook.stderr}`);
    }

    // Now freeze error count at 6 for 3 identical turns -> trips on 3rd turn!
    fs.writeFileSync(path.join(repoDir, 'err-count.txt'), '6');
    const trip1 = spawnSync('node', [CLI, 'verify-hook', repoDir, '--claude-stop-adapter', '--task-id', 'same-hook'], {
      cwd: repoDir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '8' },
      encoding: 'utf8',
    });
    assert.equal(trip1.status, 2);
    const trip2 = spawnSync('node', [CLI, 'verify-hook', repoDir, '--claude-stop-adapter', '--task-id', 'same-hook'], {
      cwd: repoDir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '8' },
      encoding: 'utf8',
    });
    assert.equal(trip2.status, 2);
    const trip3 = spawnSync('node', [CLI, 'verify-hook', repoDir, '--claude-stop-adapter', '--task-id', 'same-hook'], {
      cwd: repoDir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '8' },
      encoding: 'utf8',
    });
    assert.equal(trip3.status, 0, '3 identical failures MUST trip breaker on attempt 3');
    const tripJson = JSON.parse(trip3.stdout.trim());
    assert.equal(tripJson.continue, true);
    assert.match(tripJson.systemMessage, /stalled 3x/);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('v2.0.0 Fix #2: Self-tamper + expanded destructive deny rules block bypasses while allowing --force-with-lease, and no-op .harness/verify.cmd fails closed in proveRepo, auditRepo, verify-loop, and verify-hook', () => {
  // 1. Dropped dead Write(.env) rules; added self-tamper + expanded destructive rules
  assert.equal(DEFAULT_DENY_RULES.includes('Write(.env)'), false);
  assert.equal(DEFAULT_DENY_RULES.includes('Write(.env.*)'), false);

  const mustBlock = [
    'Edit(.harness/verify.cmd)',
    'Edit(.harness/verify-loop.mjs)',
    'Edit(.claude/settings.json)',
    'Bash(git -C . push --force)',
    'Bash(git -C /tmp/repo push origin main --force)',
    'Bash(git push origin +main)',
    'Bash(rm -r -f dist)',
    'Bash(git clean -xdf)',
    'Read(.env)',
    'Edit(.env)',
    'Edit(.env.local)',
  ];
  for (const probe of mustBlock) {
    assert.equal(matchesDenyRule(probe, DEFAULT_DENY_RULES), true, `Must BLOCK: ${probe}`);
  }

  const mustAllow = [
    'Bash(git push --force-with-lease)',
    'Bash(git push origin main --force-with-lease)',
    'Bash(git push origin main)',
  ];
  for (const probe of mustAllow) {
    assert.equal(matchesDenyRule(probe, DEFAULT_DENY_RULES), false, `Must ALLOW: ${probe}`);
  }

  // 2. Writing `true`, `:`, or `exit 0` to `.harness/verify.cmd` MUST fail closed everywhere!
  const dir = makeNodeRepo('v200-fix2-noop-');
  try {
    minimalRepo(dir);
    assert.equal(proveRepo(dir).passed, true);

    for (const noopStub of ['true\n', ':\n', 'exit 0\n']) {
      fs.writeFileSync(path.join(dir, '.harness/verify.cmd'), noopStub, 'utf8');

      const proved = proveRepo(dir);
      assert.equal(proved.passed, false, `proveRepo MUST fail for verify.cmd=${JSON.stringify(noopStub)}`);
      const strictCheck = proved.checks.find((c) => c.id === 'VERIFY_LOOP_STRICT_BLOCKS_FAILURE');
      assert.equal(strictCheck.passed, false);
      assert.equal(strictCheck.errorCode, 'VERIFY_CMD_IS_NOOP');
      assert.match(strictCheck.detail, /VERIFY_CMD_IS_NOOP/);

      const audited = auditRepo(dir);
      assert.equal(audited.passed, false);
      assert.ok(audited.warnings.some((w) => /VERIFY_CMD_IS_NOOP/.test(w)), 'auditRepo MUST flag VERIFY_CMD_IS_NOOP');
      assert.equal(audited.enforced.includes('stop_hook_verification'), false);

      const loopRun = spawnSync('node', ['.harness/verify-loop.mjs', '--strict'], { cwd: dir, encoding: 'utf8' });
      assert.equal(loopRun.status, 2);
      assert.match(loopRun.stderr, /VERIFY_CMD_IS_NOOP/);

      const hookRun = spawnSync('node', [CLI, 'verify-hook', dir, '--claude-stop-adapter'], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.equal(hookRun.status, 2);
      assert.match(hookRun.stderr, /VERIFY_CMD_IS_NOOP/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.0.0 Fix #3: Stop-hook stdin session_id isolates failure counts so 2 failures in sess-A NEVER trip sess-B attempt 1', () => {
  const dir = makeNodeRepo('v200-fix3-session-');
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'session-iso', scripts: { test: 'node -e "console.error(\'same err\'); process.exit(1)"' } })
    );
    minimalRepo(dir);

    // Part A: generated `.harness/verify-loop.mjs --claude-stop-adapter`
    const runLoopWithSession = (sessionId) =>
      spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter'], {
        cwd: dir,
        input: JSON.stringify({ session_id: sessionId }),
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '6' },
        encoding: 'utf8',
      });

    assert.equal(runLoopWithSession('sess-A').status, 2);
    assert.equal(runLoopWithSession('sess-A').status, 2);

    // sess-B attempt 1 MUST exit 2 (retry), NOT 0 (tripped breaker)!
    const sessBLoop = runLoopWithSession('sess-B');
    assert.equal(sessBLoop.status, 2, `sess-B attempt 1 must return exit 2, got ${sessBLoop.status}, stdout=${sessBLoop.stdout}`);
    assert.match(sessBLoop.stderr, /attempt 1\/6/);

    // Meanwhile sess-A attempt 3 DOES trip its own session breaker (exit 0 + systemMessage)
    const sessATrip = runLoopWithSession('sess-A');
    assert.equal(sessATrip.status, 0);
    assert.equal(JSON.parse(sessATrip.stdout.trim()).continue, true);

    // Part B: built-in `harnesskit verify-hook --claude-stop-adapter`
    const runHookWithSession = (sessionId) =>
      spawnSync('node', [CLI, 'verify-hook', dir, '--claude-stop-adapter', '--task-id', 'hook-iso'], {
        cwd: dir,
        input: JSON.stringify({ session_id: sessionId }),
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '6' },
        encoding: 'utf8',
      });

    assert.equal(runHookWithSession('sess-A').status, 2);
    assert.equal(runHookWithSession('sess-A').status, 2);
    const sessBHook = runHookWithSession('sess-B');
    assert.equal(sessBHook.status, 2, 'verify-hook sess-B attempt 1 must return exit 2 (retry, NOT tripped)');
    assert.match(sessBHook.stderr, /attempt 1\/6/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.0.0 Fix #4: Zero-copy plugin hooks/hooks.json, verify-hook unconfigured behavior, and ${CLAUDE_PLUGIN_ROOT} in SKILL.md', () => {
  // 1. hooks/hooks.json structure
  const hooksPath = path.join(ROOT, 'hooks/hooks.json');
  assert.equal(fs.existsSync(hooksPath), true);
  const hooksJson = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  const stopCmd = hooksJson.hooks.Stop[0].hooks[0].command;
  assert.equal(stopCmd, 'node "${CLAUDE_PLUGIN_ROOT}/bin/harnesskit.mjs" verify-hook --claude-stop-adapter');

  // 2. Unconfigured markdown-only folder: --claude-stop-adapter emits systemMessage & exits 0; --strict fails closed (exit 2)
  const docsOnlyDir = makeTempDir('v200-fix4-docs-');
  try {
    fs.writeFileSync(path.join(docsOnlyDir, 'NOTES.md'), '# Scratch notes\n');

    const adapterRun = spawnSync('node', [CLI, 'verify-hook', docsOnlyDir, '--claude-stop-adapter'], {
      cwd: docsOnlyDir,
      encoding: 'utf8',
    });
    assert.equal(adapterRun.status, 0);
    const payload = JSON.parse(adapterRun.stdout.trim());
    assert.equal(payload.continue, true);
    assert.match(payload.systemMessage, /no verification command configured/i);

    const strictRun = spawnSync('node', [CLI, 'verify-hook', docsOnlyDir, '--strict'], {
      cwd: docsOnlyDir,
      encoding: 'utf8',
    });
    assert.equal(strictRun.status, 2);
    assert.match(strictRun.stderr, /VERIFY_CMD_UNCONFIGURED/);
  } finally {
    fs.rmSync(docsOnlyDir, { recursive: true, force: true });
  }

  // 3. SKILL.md uses ${CLAUDE_PLUGIN_ROOT}, lists only 3 read-only MCP tools, zero deleted org commands, zero em/en dashes
  const skill = fs.readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /node bin\/harnesskit\.mjs/);
  assert.match(skill, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/harnesskit\.mjs"/);
  assert.match(skill, /harness_audit_repo/);
  assert.match(skill, /harness_validate_graph/);
  assert.match(skill, /harness_prove_guards/);
  assert.doesNotMatch(skill, /subharness|snapshot|failure-log|failures log/i);
  assert.equal(/[\u2013\u2014]/.test(skill), false, 'SKILL.md must contain zero em/en dashes');
});

test('v2.0.0 Fix #5: Honest Enforced-vs-Missing summary, @AGENTS.md import exemption, Config Rule-Matcher Proof label, typecheck-only team init.sh, CI workflow, zero deleted org modules, and zero em/en dashes in README', () => {
  // 1. @AGENTS.md in CLAUDE.md and GEMINI.md is NOT penalized as hollow
  const dir = makeNodeRepo('v200-fix5-');
  try {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Canonical Agent Router\nFollow tests and deterministic guardrails.\n');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
    fs.writeFileSync(path.join(dir, 'GEMINI.md'), '@./AGENTS.md\n');
    minimalRepo(dir);

    const report = auditRepo(dir);
    const claudeInst = report.instructionFiles.find((f) => f.file === 'CLAUDE.md');
    const geminiInst = report.instructionFiles.find((f) => f.file === 'GEMINI.md');
    assert.equal(claudeInst.isImportDirective, true);
    assert.equal(claudeInst.hollow, false);
    assert.equal(geminiInst.isImportDirective, true);
    assert.equal(geminiInst.hollow, false);
    assert.equal(report.warnings.some((w) => /HOLLOW_INSTRUCTION_FILE/.test(w)), false);

    // Honest --summary format: Enforced | Configured Only | Missing, NO /100 vanity headline
    const summary = formatAuditSummary(report);
    assert.match(summary, /Enforced: \d+ \| Configured Only: \d+ \| Missing: \d+/);
    assert.doesNotMatch(summary, /\/100/);

    // Honest proveRepo Config Rule-Matcher Proof labeling
    const proved = proveRepo(dir);
    assert.equal(proved.passed, true);
    const denyCheck = proved.checks.find((c) => c.id === 'DENY_RULES_ACTIVE');
    assert.equal(denyCheck.kind, 'config_rule_matcher_proof');
    assert.match(denyCheck.name, /Config Rule-Matcher Proof/);
    assert.match(denyCheck.detail, /not a live Claude Code host/);
    const proveTxt = formatProveReport(proved);
    assert.match(proveTxt, /Config Rule-Matcher Proof/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 2. TypeScript typecheck-only repo (`upgrade --tier team`) writes `npm run typecheck` to `.harness/init.sh`, NOT hardcoded `npm test`
  const tsDir = makeTempDir('v200-fix5-ts-');
  try {
    fs.writeFileSync(
      path.join(tsDir, 'package.json'),
      JSON.stringify({ name: 'ts-typecheck-only', scripts: { typecheck: 'tsc --noEmit' } }, null, 2)
    );
    fs.writeFileSync(path.join(tsDir, 'tsconfig.json'), '{}\n');

    upgradeRepo(tsDir, { tier: 'team' });
    const initSh = fs.readFileSync(path.join(tsDir, '.harness/init.sh'), 'utf8');
    assert.match(initSh, /^npm run typecheck$/m);
    assert.doesNotMatch(initSh, /^npm test$/m);
    const features = JSON.parse(fs.readFileSync(path.join(tsDir, '.harness/features.json'), 'utf8'));
    assert.equal(features.features[0].verificationCommand, 'npm run typecheck');
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }

  // 3. Self-dogfooding CI workflow exists
  const ciYml = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ciYml, /npm test/);
  assert.match(ciYml, /audit \. --summary/);
  assert.match(ciYml, /prove/);

  // 4. README.md has razor-sharp pitch and ZERO em/en dashes
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Your coding agent can't say it's done until your tests pass, and it won't burn tokens looping\./);
  assert.equal(/[\u2013\u2014]/.test(readme), false, 'README.md must contain zero em/en dashes');

  // 5. All 7 deleted org modules are gone from src/ and 4 test files gone from test/
  for (const deletedSrc of ['ideate.mjs', 'subharness.mjs', 'timeline.mjs', 'council-lint.mjs', 'handoff.mjs', 'failure-loop.mjs', 'snapshot.mjs']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'src', deletedSrc)), false, `Deleted org module must not exist: src/${deletedSrc}`);
  }
  for (const deletedTest of ['ideate.test.mjs', 'timeline.test.mjs', 'handoff-council.test.mjs', 'failure-loop.test.mjs']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'test', deletedTest)), false, `Deleted org test must not exist: test/${deletedTest}`);
  }

  // 6. Default read-only MCP exposes exact 3 tools and harness_prove_guards works in read-only mode
  assert.deepEqual([...READ_ONLY_TOOL_NAMES].sort(), [
    'harness_audit_repo',
    'harness_prove_guards',
    'harness_validate_graph',
  ]);
  const proveMcp = handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: { name: 'harness_prove_guards', arguments: { repoDir: ROOT } },
  });
  assert.equal(proveMcp.result.isError, undefined);
  assert.equal(typeof JSON.parse(proveMcp.result.content[0].text).passed, 'boolean');

  // 7. CLI `audit . --summary` runs cleanly on HarnessKit itself
  const selfSummary = execFileSync('node', [CLI, 'audit', ROOT, '--summary'], { encoding: 'utf8' });
  assert.match(selfSummary, /Enforced: \d+ \| Configured Only: \d+ \| Missing: \d+/);
});
