import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  hashFailure,
  normalizeFailureOutput,
  recordLoopIteration,
  resetLoopBreaker,
} from '../src/convergence.mjs';
import {
  minimalRepo,
  parseJsonc,
  quickstartRepo,
  scaffoldRepo,
  stripJsonComments,
} from '../src/scaffold.mjs';
import { auditRepo, detectRepoStack } from '../src/audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, '../bin/harnesskit.mjs');
const PROJECT_ROOT = path.resolve(__dirname, '../../..');

function makeTempDir(prefix = 'harnesskit-verifier-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Bug #1: normalizeFailureOutput strips ANSI, duration_ms, durations, ISO/wall timestamps, hex addresses, /tmp paths, and trailing whitespace so identical failures trip oscillation', () => {
  const sampleA = [
    '\u001b[31mFAIL\u001b[0m src/player.test.mjs   ',
    '  AssertionError: expected 3 to equal 4 at 0x7fff5fbff8a0   ',
    '  temp: /tmp/sample-run-abc123/arena.gd:42:11',
    '  timestamp: 2026-12-27T15:01:02.123Z (15:01:02)',
    '  duration_ms: 142.817',
    '  elapsed: 1.25s / 45 sec / 2 min / 89ms   ',
  ].join('\n');

  const sampleB = [
    '\u001b[33mFAIL\u001b[0m src/player.test.mjs',
    '  AssertionError: expected 3 to equal 4 at 0xdeadbeef0014',
    '  temp: /tmp/sample-run-xyz987/arena.gd:99:4',
    '  timestamp: 2026-12-27T15:09:59.987Z (15:09:59)',
    '  duration_ms: 918.004',
    '  elapsed: 9.81s / 12 sec / 7 min / 412ms',
  ].join('\n');

  const normA = normalizeFailureOutput(sampleA);
  const normB = normalizeFailureOutput(sampleB);
  assert.equal(normA, normB);
  assert.doesNotMatch(normA, /\u001b/);
  assert.doesNotMatch(normA, /142\.817|0x7fff|sample-run-abc123|15:01:02/);

  const fpA = hashFailure('npm test', sampleA);
  const fpB = hashFailure('npm test', sampleB);
  assert.equal(fpA, fpB);

  // Confirm convergence tracker trips stalled breaker on 3 runs with different volatile noise
  const dir = makeTempDir('verifier-bug1-');
  try {
    const r1 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: sampleA, maxSameError: 3 });
    assert.equal(r1.status, 'converging');
    assert.equal(r1.exitCode, 2);

    const r2 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: sampleB, maxSameError: 3 });
    assert.equal(r2.status, 'converging');
    assert.equal(r2.signature, r1.signature);

    const sampleC = sampleA.replace('142.817', '501.333').replace('abc123', 'qqq555').replace('15:01:02', '15:22:33');
    const r3 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: sampleC, maxSameError: 3 });
    assert.equal(r3.status, 'stalled');
    assert.equal(r3.circuitBreakerTripped, true);
    assert.equal(r3.escalationEmitted, true);
    assert.equal(r3.exitCode, 0);
    assert.equal(r3.signature, fpA);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Bug #2: circuit breaker never fails open on subsequent failures, workspace edits, or repeat runs; supports --reset-breaker', () => {
  // Part A: convergence.mjs API
  const dir = makeTempDir('verifier-bug2-api-');
  try {
    fs.writeFileSync(path.join(dir, 'game.gd'), 'var hp = 10\n');

    recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error A at 10ms', maxSameError: 2 });
    const tripped = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error A at 22ms', maxSameError: 2 });
    assert.equal(tripped.status, 'stalled');
    assert.equal(tripped.exitCode, 0);
    assert.equal(tripped.escalationEmitted, true);

    const stateAfterTrip = JSON.parse(fs.readFileSync(path.join(dir, '.harness/.loop-state.json'), 'utf8'));
    assert.equal(stateAfterTrip.tripped, true);
    assert.equal(stateAfterTrip.trippedFingerprint, tripped.signature);
    assert.ok(stateAfterTrip.trippedTreeHash);
    assert.equal(stateAfterTrip.escalationEmitted, true);

    // Repeat identical failure on unchanged workspace -> MUST FAIL CLOSED (exit 2), NOT fail open!
    const repeatSame = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error A at 99ms', maxSameError: 2 });
    assert.equal(repeatSame.status, 'tripped_fail_closed');
    assert.equal(repeatSame.escalationAlreadyEmitted, true);
    assert.equal(repeatSame.exitCode, 2);

    // Brand-new Error B while tripped -> MUST RE-ARM and FAIL CLOSED (exit 2)!
    const newError = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error B: null shader', maxSameError: 2 });
    assert.equal(newError.status, 'converging');
    assert.equal(newError.breakerRearmed, true);
    assert.equal(newError.rearmReason, 'new_failure_signature');
    assert.equal(newError.exitCode, 2);
    assert.equal(newError.totalIterations, 1);

    // Trip again on Error B, then edit a source file -> MUST RE-ARM and FAIL CLOSED (exit 2)!
    const trippedB = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error B: null shader', maxSameError: 2 });
    assert.equal(trippedB.status, 'stalled');
    assert.equal(trippedB.exitCode, 0);

    fs.writeFileSync(path.join(dir, 'game.gd'), 'var hp = 20\n');
    const afterEdit = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'Error B: null shader', maxSameError: 2 });
    assert.equal(afterEdit.breakerRearmed, true);
    assert.equal(afterEdit.rearmReason, 'workspace_changed');
    assert.equal(afterEdit.exitCode, 2);

    // Explicit resetLoopBreaker clears tripped state cleanly
    const reset = resetLoopBreaker(dir);
    assert.equal(reset.status, 'reset');
    assert.equal(reset.exitCode, 0);
    const clearedState = JSON.parse(fs.readFileSync(path.join(dir, '.harness/.loop-state.json'), 'utf8'));
    assert.equal(clearedState.tripped, false);
    assert.equal(clearedState.iterations.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Part B: live scaffolded .harness/verify-loop.mjs end-to-end execution
  const repoDir = makeTempDir('verifier-bug2-cli-');
  try {
    fs.writeFileSync(path.join(repoDir, 'mode.txt'), 'A\n');
    fs.writeFileSync(
      path.join(repoDir, 'run-test.mjs'),
      `import fs from 'node:fs';
const mode = fs.readFileSync('mode.txt', 'utf8').trim();
const ts = new Date().toISOString();
const dur = (Math.random() * 500 + 10).toFixed(3);
console.error('\\x1b[31mFAIL\\x1b[0m mode=' + mode + ' duration_ms: ' + dur + ' at ' + ts + ' ptr 0x' + Math.floor(Math.random()*1e8).toString(16));
process.exit(1);
`
    );
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'verifier-breaker-test', scripts: { test: 'node run-test.mjs' } }, null, 2)
    );
    minimalRepo(repoDir);

    const runLoop = (extraArgs = ['--claude-stop-adapter']) =>
      spawnSync('node', ['.harness/verify-loop.mjs', ...extraArgs], {
        cwd: repoDir,
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '5' },
        encoding: 'utf8',
      });

    // Attempt 1 (Error A) -> exit 2
    const r1 = runLoop();
    assert.equal(r1.status, 2);

    // Attempt 2 (Error A with different random duration_ms / hex / timestamp) -> trips -> exit 0 + systemMessage JSON on stdout!
    const r2 = runLoop();
    assert.equal(r2.status, 0, `Expected breaker release exit 0 on 2nd identical failure, stderr:\n${r2.stderr}`);
    const r2Json = JSON.parse(r2.stdout.trim());
    assert.equal(r2Json.continue, true);
    assert.match(r2Json.systemMessage, /HarnessKit circuit breaker tripped/);

    // Attempt 3 (Exact same Error A, unchanged workspace) -> STAYS RELEASED (exit 0 + systemMessage JSON on stdout)!
    const r3 = runLoop();
    assert.equal(r3.status, 0, `Expected --claude-stop-adapter to stay released on unchanged tree, stderr:\n${r3.stderr}`);
    const r3Json = JSON.parse(r3.stdout.trim());
    assert.equal(r3Json.continue, true);
    assert.match(r3Json.systemMessage, /Verification paused until repo files change/);

    // Meanwhile --strict mode STILL fails closed (exit 1)!
    const rStrict = runLoop(['--strict']);
    assert.equal(rStrict.status, 1);

    // Switch to Error B (edits mode.txt AND changes failure) -> MUST RE-ARM and FAIL CLOSED (exit 2)!
    fs.writeFileSync(path.join(repoDir, 'mode.txt'), 'B\n');
    const r4 = runLoop();
    assert.equal(r4.status, 2);
    assert.match(r4.stderr, /Re-armed/);

    // Explicit --reset-breaker exits 0 and clears state
    const rReset = runLoop(['--reset-breaker']);
    assert.equal(rReset.status, 0);
    assert.match(rReset.stderr, /Circuit breaker reset and re-armed/);
    const state = JSON.parse(fs.readFileSync(path.join(repoDir, '.harness/.loop-state.json'), 'utf8'));
    assert.equal(state.tripped, false);
    assert.equal(state.iterations.length, 0);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Bug #3: JSONC comments & trailing commas preserve existing .claude/settings.json rules without touching URLs, and unparseable JSON is backed up and never wiped', () => {
  // Unit test stripJsonComments on URLs + line/block comments + trailing commas
  const jsoncInput = `{
    // Line comment about Claude permissions
    "homepage": "https://example.com/docs//keep/*not-a-comment*/",
    /* Block comment
       spanning multiple lines */
    "permissions": {
      "allow": [
        "Bash(npm test)", // trailing comma below
      ],
      "deny": [
        "Read(secrets/**)",
        "Bash(curl https://evil.example/upload)",
      ],
    },
    "hooks": {
      "PreToolUse": [
        { "hooks": [{ "type": "command", "command": "node scripts/pre-guard.mjs" }] },
      ],
      "Stop": [
        { "hooks": [{ "type": "command", "command": "bash scripts/custom-stop.sh" }] },
      ],
    },
  }`;

  const stripped = stripJsonComments(jsoncInput);
  const parsed = parseJsonc(jsoncInput);
  assert.equal(parsed.homepage, 'https://example.com/docs//keep/*not-a-comment*/');
  assert.deepEqual(parsed.permissions.allow, ['Bash(npm test)']);
  assert.ok(stripped.includes('https://example.com/docs//keep/*not-a-comment*/'));

  // End-to-end merge via quickstartRepo preserves every pre-existing rule, hook, AND comment verbatim + writes .bak!
  const dir = makeTempDir('verifier-bug3-jsonc-');
  try {
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'test/smoke.test.mjs'),
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.ok(true));\n`
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'jsonc-repo', scripts: { test: 'node --test' } })
    );
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude/settings.json'), jsoncInput);

    // auditRepo itself must also parse JSONC cleanly
    const res = quickstartRepo(dir);
    assert.equal(res.warnings.length, 0);
    // Automatic .bak backup written with exact original bytes before modification
    assert.equal(res.settingsBackup, '.claude/settings.json.bak');
    assert.equal(fs.readFileSync(path.join(dir, '.claude/settings.json.bak'), 'utf8'), jsoncInput);

    const mergedRaw = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    // Original line & block comments survive verbatim!
    assert.ok(mergedRaw.includes('// Line comment about Claude permissions'));
    assert.ok(mergedRaw.includes('/* Block comment'));
    assert.ok(mergedRaw.includes('// trailing comma below'));

    const merged = parseJsonc(mergedRaw);
    assert.equal(merged.homepage, 'https://example.com/docs//keep/*not-a-comment*/');
    assert.deepEqual(merged.permissions.allow, ['Bash(npm test)']);
    assert.ok(merged.permissions.deny.includes('Read(secrets/**)'));
    assert.ok(merged.permissions.deny.includes('Bash(curl https://evil.example/upload)'));
    assert.ok(merged.permissions.deny.includes('Read(.env.*)'));
    assert.ok(merged.permissions.deny.includes('Bash(git push --force)'));
    assert.ok(merged.permissions.deny.includes('Bash(git push * --force)'));
    assert.equal(merged.permissions.deny.includes('Bash(git push --force*)'), false);
    assert.equal(merged.hooks.PreToolUse.length, 1);
    assert.equal(merged.hooks.PreToolUse[0].hooks[0].command, 'node scripts/pre-guard.mjs');
    assert.equal(merged.hooks.Stop.length, 2);
    assert.ok(JSON.stringify(merged.hooks.Stop).includes('bash scripts/custom-stop.sh'));
    assert.ok(JSON.stringify(merged.hooks.Stop).includes('CLAUDE_PROJECT_DIR'));
    assert.ok(JSON.stringify(merged.hooks.Stop).includes('verify-loop.mjs'));

    // Re-running quickstart must NOT duplicate any rule or hook and must STILL keep comments intact
    quickstartRepo(dir);
    const mergedTwiceRaw = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    assert.ok(mergedTwiceRaw.includes('// Line comment about Claude permissions'));
    const mergedTwice = parseJsonc(mergedTwiceRaw);
    assert.equal(mergedTwice.hooks.Stop.length, 2);
    assert.equal(mergedTwice.permissions.deny.length, merged.permissions.deny.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Unparseable broken JSON -> NEVER wiped to {}, backup created, original preserved intact!
  const brokenDir = makeTempDir('verifier-bug3-broken-');
  try {
    fs.writeFileSync(
      path.join(brokenDir, 'package.json'),
      JSON.stringify({ name: 'broken-json-repo', scripts: { test: 'node --test' } })
    );
    fs.mkdirSync(path.join(brokenDir, '.claude'), { recursive: true });
    const brokenRaw = '{\n  "permissions": {\n    "deny": ["Read(vault/**)"   // missing closing brackets!\n';
    fs.writeFileSync(path.join(brokenDir, '.claude/settings.json'), brokenRaw);

    const res = quickstartRepo(brokenDir);
    // Original file MUST remain byte-for-byte intact
    assert.equal(fs.readFileSync(path.join(brokenDir, '.claude/settings.json'), 'utf8'), brokenRaw);
    // Timestamped backup MUST exist with exact original content
    assert.ok(res.settingsBackup && res.settingsBackup.startsWith('.claude/settings.json.bak.'));
    assert.equal(fs.readFileSync(path.join(brokenDir, res.settingsBackup), 'utf8'), brokenRaw);
    assert.ok(res.skipped.includes('.claude/settings.json'));
    assert.ok(res.warnings.some((w) => /SETTINGS_PARSE_ERROR/.test(w)));
  } finally {
    fs.rmSync(brokenDir, { recursive: true, force: true });
  }
});

test('Bug #4: six hollow stub files score < 25/100 (FAIL), unrecognized repo installs fail-closed VERIFY_CMD_UNCONFIGURED sentinel, expanded runners detected, and host workspace still scores 100/100', () => {
  // 1. Six hollow stub files (the "theater" trap) MUST score < 25/100
  const hollowDir = makeTempDir('verifier-bug4-hollow-');
  try {
    fs.mkdirSync(path.join(hollowDir, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(hollowDir, '.harness'), { recursive: true });

    // Stub 1: hollow settings.json (only 1 deny rule + no-op echo hook)
    fs.writeFileSync(
      path.join(hollowDir, '.claude/settings.json'),
      JSON.stringify({
        permissions: { deny: ['Read(.env)'] },
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo ok' }] }] },
      })
    );
    // Stub 2: hollow verify-loop.mjs (< 200 bytes, no exit(2), fake keywords)
    fs.writeFileSync(
      path.join(hollowDir, '.harness/verify-loop.mjs'),
      '// circuit-breaker MAX_ITERATIONS\nprocess.exit(0);\n'
    );
    // Stub 3: hollow progress.md (< 40 bytes)
    fs.writeFileSync(path.join(hollowDir, '.harness/progress.md'), '# progress\n');
    // Stub 4: hollow graph.json (nodes missing id/type)
    fs.writeFileSync(path.join(hollowDir, '.harness/graph.json'), JSON.stringify({ nodes: [{}, {}] }));
    // Stub 5: empty failure-log.jsonl
    fs.writeFileSync(path.join(hollowDir, '.harness/failure-log.jsonl'), '');
    // Stub 6: hollow CLAUDE.md (<= 50 bytes)
    fs.writeFileSync(path.join(hollowDir, 'CLAUDE.md'), '# stub\n');

    const hollowReport = auditRepo(hollowDir);
    assert.ok(
      hollowReport.score < 25,
      `Expected 6 hollow stub files to score < 25/100, got ${hollowReport.score}/100`
    );
    assert.equal(hollowReport.maturityLevel, 0);
    assert.equal(hollowReport.checks.find((c) => c.id === 'L2_DETERMINISTIC_WALLS').passed, false);
    assert.equal(hollowReport.checks.find((c) => c.id === 'L3_STOP_HOOK_LOOP').passed, false);
    assert.equal(hollowReport.checks.find((c) => c.id === 'L4_CONVERGENCE_AND_BUDGET').passed, false);
    assert.equal(hollowReport.checks.find((c) => c.id === 'L5_EXECUTION_GRAPH').passed, false);
    assert.equal(hollowReport.checks.find((c) => c.id === 'L7_FAILURE_ATTRIBUTION').passed, false);

    // Even if a package.json exists, 6 hollow stub files MUST still score < 25/100!
    fs.writeFileSync(
      path.join(hollowDir, 'package.json'),
      JSON.stringify({ name: 'hollow-with-pkg', scripts: { test: 'node --test' } })
    );
    const hollowWithPkg = auditRepo(hollowDir);
    assert.ok(
      hollowWithPkg.score < 25,
      `Expected 6 hollow stub files + package.json to score < 25/100, got ${hollowWithPkg.score}/100`
    );
  } finally {
    fs.rmSync(hollowDir, { recursive: true, force: true });
  }

  // 2. Unrecognized Godot repo (without a configured test runner) MUST NOT install silent always-pass check
  const godotDir = makeTempDir('verifier-bug4-godot-');
  try {
    fs.writeFileSync(path.join(godotDir, 'project.godot'), '[application]\nconfig/name="SampleGame"\n');
    const stack = detectRepoStack(godotDir);
    assert.ok(stack.languages.includes('godot'));
    assert.equal(stack.testCommand, null);

    const initRes = scaffoldRepo(godotDir);
    assert.ok(initRes.warnings.some((w) => /VERIFY_CMD_UNCONFIGURED/.test(w)));

    // Executing generated verify-loop.mjs MUST FAIL CLOSED (exit 2), never exit 0!
    const run = spawnSync('node', ['.harness/verify-loop.mjs'], {
      cwd: godotDir,
      encoding: 'utf8',
    });
    assert.equal(run.status, 2, `Expected unconfigured verify-loop.mjs to exit 2, got ${run.status}`);
    assert.match(run.stderr, /VERIFY_CMD_UNCONFIGURED/);

    // Audit MUST NOT award L3 Stop hook credit to an unconfigured verify-loop
    const godotAudit = auditRepo(godotDir);
    assert.equal(godotAudit.checks.find((c) => c.id === 'L3_STOP_HOOK_LOOP').passed, false);
  } finally {
    fs.rmSync(godotDir, { recursive: true, force: true });
  }

  // 3. Expanded stack detection: justfile, CMakeLists.txt, scripts/test.sh
  const runnersDir = makeTempDir('verifier-bug4-runners-');
  try {
    fs.writeFileSync(path.join(runnersDir, 'justfile'), 'test:\n  echo running\n');
    assert.equal(detectRepoStack(runnersDir).testCommand, 'just test');

    fs.rmSync(path.join(runnersDir, 'justfile'));
    fs.writeFileSync(path.join(runnersDir, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\n');
    assert.equal(detectRepoStack(runnersDir).testCommand, 'ctest --test-dir build --output-on-failure');

    fs.rmSync(path.join(runnersDir, 'CMakeLists.txt'));
    fs.mkdirSync(path.join(runnersDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(runnersDir, 'scripts/test.sh'), '#!/usr/bin/env bash\nexit 0\n');
    assert.equal(detectRepoStack(runnersDir).testCommand, 'bash scripts/test.sh');
  } finally {
    fs.rmSync(runnersDir, { recursive: true, force: true });
  }

  // 4. Optional parent monorepo self-audit (when running inside a host workspace with graph.json)
  if (fs.existsSync(path.join(PROJECT_ROOT, '.harness', 'graph.json'))) {
    const selfReport = auditRepo(PROJECT_ROOT, { strictGates: true });
    assert.equal(selfReport.strictGatesValid, true);
    assert.ok(selfReport.enforced.length >= 3, `Expected >= 3 enforced guardrails, got ${selfReport.enforced.length}`);
  }
});

test('Bonus: `harnesskit init --minimal` installs ONLY the 2 high-leverage guardrails with zero extra ceremony', () => {
  const dir = makeTempDir('verifier-minimal-');
  try {
    fs.writeFileSync(path.join(dir, 'project.godot'), '[application]\nconfig/name="SampleGame"\n');
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts/test.mjs'), 'process.exit(0);\n');

    const cliOut = execFileSync('node', [CLI, 'init', dir, '--minimal'], { encoding: 'utf8' });
    const parsed = JSON.parse(cliOut);
    assert.equal(parsed.tier, 'minimal');
    assert.deepEqual(parsed.written.sort(), ['.claude/settings.json', '.harness/verify-loop.mjs']);
    assert.equal(parsed.stack.testCommand, 'node scripts/test.mjs');

    // Only the 2 guardrail files exist — zero extra ceremony!
    assert.equal(fs.existsSync(path.join(dir, '.claude/settings.json')), true);
    assert.equal(fs.existsSync(path.join(dir, '.harness/verify-loop.mjs')), true);
    assert.equal(fs.existsSync(path.join(dir, '.harness/progress.md')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/graph.json')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/features.json')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/failure-log.jsonl')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/init.sh')), false);

    // Generated verify-loop.mjs executes node scripts/test.mjs and exits 0 cleanly on all OSes
    const run = spawnSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
