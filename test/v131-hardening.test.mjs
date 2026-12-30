import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CLAUDE_STOP_HOOK_COMMAND,
  DEFAULT_DENY_RULES,
  auditRepo,
  isNoopShellCommand,
  matchesDenyRule,
  proveRepo,
} from '../src/audit.mjs';
import {
  mergeClaudeSettings,
  minimalRepo,
  parseJsonc,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from '../src/scaffold.mjs';
import {
  LATEST_PROTOCOL_VERSION,
  READ_ONLY_TOOL_NAMES,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOLS,
  handleJsonRpcMessage,
} from '../src/mcp-server.mjs';
import { validateGraph } from '../src/graph.mjs';
import { computeWorkspaceTreeHash } from '../src/convergence.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin/harnesskit.mjs');

function makeTempDir(prefix = 'harnesskit-v131-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createRealNodeRepo(prefix = 'harnesskit-v131-node-') {
  const dir = makeTempDir(prefix);
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'test/pass.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('passes', () => assert.equal(2 + 2, 4));\n`
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'real-node-repo', scripts: { test: 'node --test' } }, null, 2)
  );
  return dir;
}

test('v1.3.1 Fix #1: Stop hook resolves from nested subdirectory via $CLAUDE_PROJECT_DIR and audit recognizes both legacy & $CLAUDE_PROJECT_DIR paths', () => {
  const dir = createRealNodeRepo('v131-fix1-');
  try {
    minimalRepo(dir);
    const settings = parseJsonc(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
    const hookCmd = settings.hooks.Stop[0].hooks[0].command;
    assert.equal(hookCmd, CLAUDE_STOP_HOOK_COMMAND);
    assert.match(hookCmd, /\$\{CLAUDE_PROJECT_DIR:-\.\}\/\.harness\/verify-loop\.mjs/);

    // Execute generated hook command from a deeply nested subfolder with CLAUDE_PROJECT_DIR=<repoRoot>
    const nestedDir = path.join(dir, 'sub', 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });

    // Git for Windows normally adds only git.exe to PATH.
    const gitShell = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'sh.exe');
    const shell = process.platform === 'win32' && fs.existsSync(gitShell) ? gitShell : 'sh';
    const passRun = spawnSync(shell, ['-c', hookCmd], {
      cwd: nestedDir,
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, HARNESS_TASK_ID: 'sub-pass' },
      encoding: 'utf8',
    });
    assert.equal(passRun.status, 0, `Expected nested Stop hook to pass, stderr:\n${passRun.stderr}`);
    // State file MUST be written at repo root .harness/, NOT inside sub/nested/.harness/
    assert.equal(fs.existsSync(path.join(dir, '.harness/loop-state.sub-pass.json')), true);
    assert.equal(fs.existsSync(path.join(nestedDir, '.harness')), false);

    // Forced failing command from nested subfolder MUST block with exit 2
    const failRun = spawnSync(shell, ['-c', hookCmd], {
      cwd: nestedDir,
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: dir,
        HARNESS_TASK_ID: 'sub-fail',
        HARNESS_VERIFY_CMD: 'node -e "console.error(\'nested fail\'); process.exit(1)"',
      },
      encoding: 'utf8',
    });
    assert.equal(failRun.status, 2);

    // auditRepo recognizes $CLAUDE_PROJECT_DIR Stop hook cleanly
    const auditModern = auditRepo(dir);
    assert.equal(auditModern.checks.find((c) => c.id === 'L3_STOP_HOOK_LOOP').passed, true);

    // auditRepo ALSO recognizes legacy `node .harness/verify-loop.mjs` Stop hook cleanly
    settings.hooks.Stop[0].hooks[0].command = 'node .harness/verify-loop.mjs';
    fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify(settings, null, 2));
    const auditLegacy = auditRepo(dir);
    assert.equal(auditLegacy.checks.find((c) => c.id === 'L3_STOP_HOOK_LOOP').passed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #2: Always writes .claude/settings.json.bak before modifying AND preserves JSONC comments verbatim on merge', () => {
  const dir = createRealNodeRepo('v131-fix2-');
  try {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    const originalSettings = `{
  // keep my security comment
  "permissions": {
    "allow": [
      "Bash(npm test)", // allow running tests
    ],
    "deny": [
      // keep custom vault rule
      "Read(vault/**)",
    ],
  },
  /* multi-line
     custom hook comment */
  "hooks": {
    "PreToolUse": [
      { "hooks": [{ "type": "command", "command": "node scripts/guard.mjs" }] },
    ],
  },
}
`;
    fs.writeFileSync(path.join(dir, '.claude/settings.json'), originalSettings, 'utf8');

    const res = minimalRepo(dir);
    assert.equal(res.settingsBackup, '.claude/settings.json.bak');

    // Exact original bytes backed up to .claude/settings.json.bak
    const backupPath = path.join(dir, '.claude/settings.json.bak');
    assert.equal(fs.existsSync(backupPath), true);
    assert.equal(fs.readFileSync(backupPath, 'utf8'), originalSettings);

    // Updated .claude/settings.json preserves every comment verbatim AND merges all rules cleanly
    const updatedRaw = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    assert.ok(updatedRaw.includes('// keep my security comment'));
    assert.ok(updatedRaw.includes('// allow running tests'));
    assert.ok(updatedRaw.includes('// keep custom vault rule'));
    assert.ok(updatedRaw.includes('/* multi-line'));

    const parsed = parseJsonc(updatedRaw);
    assert.deepEqual(parsed.permissions.allow, ['Bash(npm test)']);
    assert.ok(parsed.permissions.deny.includes('Read(vault/**)'));
    for (const rule of DEFAULT_DENY_RULES) {
      assert.ok(parsed.permissions.deny.includes(rule), `Missing merged deny rule: ${rule}`);
    }
    assert.equal(parsed.hooks.PreToolUse.length, 1);
    assert.equal(parsed.hooks.Stop.length, 1);
    assert.equal(parsed.hooks.Stop[0].hooks[0].command, CLAUDE_STOP_HOOK_COMMAND);

    // Idempotent second run (and quickstart) preserves comments with zero duplicates
    const secondRun = mergeClaudeSettings(updatedRaw);
    assert.equal(secondRun, updatedRaw);
    quickstartRepo(dir);
    const afterQuickstart = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    assert.ok(afterQuickstart.includes('// keep my security comment'));
    assert.equal(parseJsonc(afterQuickstart).permissions.deny.length, parsed.permissions.deny.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #3: Zero unscoped package-runner references, read-only default MCP skill, owned HarnessKit Levels 0-7 naming, and untouched plugin manifests', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, new RegExp('np' + 'x\\s+harnesskit', 'i'));
  assert.match(skill, /HarnessKit Levels 0-7 \(Harness, Loop & Graph Engineering\)/);
  assert.doesNotMatch(skill, /Anthropic Harness/i);
  assert.match(skill, /harness_audit_repo/);
  assert.match(skill, /harness_validate_graph/);
  assert.match(skill, /harness_prove_guards/);
  assert.match(skill, /--allow-writes/);
  assert.match(skill, /\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/harnesskit\.mjs/);

  const auditTool = TOOLS.find((t) => t.name === 'harness_audit_repo');
  assert.ok(auditTool);
  assert.match(auditTool.description, /HarnessKit Levels 0-7 \(Harness, Loop & Graph Engineering\)/);
  assert.doesNotMatch(auditTool.description, /Anthropic Harness/i);

  // Verify plugin/ and .claude-plugin/plugin.json identity fields remain untouched
  const rootPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(rootPlugin.name, 'harnesskit');
  assert.equal(rootPlugin.displayName, 'HarnessKit — Repo Agent Harnesses, Loops & Task Graphs');
  assert.equal(rootPlugin.author.name, 'Hypnotic Assembly LLC');

  const dirPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(dirPlugin.name, 'repo-harness-architect');
  assert.equal(dirPlugin.displayName, 'Repo Harness & Loop-Graph Architect');
});

test('v1.3.1 Fix #4: Claude Stop-hook adapter reads stop_hook_active, emits systemMessage JSON on stdout, stays released while tree unchanged, and re-arms on file edit', () => {
  const dir = createRealNodeRepo('v131-fix4-');
  try {
    fs.writeFileSync(path.join(dir, 'src.txt'), 'broken-v1\n');
    fs.writeFileSync(
      path.join(dir, 'check.mjs'),
      `import fs from 'node:fs';
const v = fs.readFileSync('src.txt', 'utf8').trim();
if (v === 'fixed') process.exit(0);
console.error('Deterministic failure for ' + v);
process.exit(1);
`
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'stop-adapter-test', scripts: { test: 'node check.mjs' } })
    );
    minimalRepo(dir);

    const runStop = (stdinObj = null, extraArgs = ['--claude-stop-adapter', '--task-id', 'stop-test']) =>
      spawnSync('node', ['.harness/verify-loop.mjs', ...extraArgs], {
        cwd: dir,
        input: stdinObj !== null ? JSON.stringify(stdinObj) : undefined,
        env: { ...process.env, HARNESS_MAX_SAME_ERROR: '3', HARNESS_MAX_ITERATIONS: '6' },
        encoding: 'utf8',
      });

    // Attempts 1 & 2 -> fail closed (exit 2)
    assert.equal(runStop().status, 2);
    assert.equal(runStop().status, 2);

    // Attempt 3 -> breaker trips! Exits 0, writes releasedTreeHash + FAILED_BREAKER_TRIPPED, prints valid JSON with systemMessage on stdout
    const trip = runStop();
    assert.equal(trip.status, 0);
    const tripJson = JSON.parse(trip.stdout.trim());
    assert.equal(tripJson.continue, true);
    assert.match(tripJson.systemMessage, /HarnessKit circuit breaker tripped/);
    assert.match(tripJson.systemMessage, /Verification paused until repo files change or --reset-breaker is run/);

    const statePath = path.join(dir, '.harness/loop-state.stop-test.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(state.status, 'FAILED_BREAKER_TRIPPED');
    assert.ok(state.releasedTreeHash && state.releasedTreeHash === state.treeHash);

    // Subsequent invocations with unchanged tree (with AND without stop_hook_active: true) MUST STAY RELEASED (exit 0 + JSON stdout)
    const repeat1 = runStop({ stop_hook_active: true });
    assert.equal(repeat1.status, 0);
    const repeat1Json = JSON.parse(repeat1.stdout.trim());
    assert.equal(repeat1Json.continue, true);
    assert.match(repeat1Json.systemMessage, /Verification paused until repo files change/);

    const repeat2 = runStop({ stop_hook_active: false });
    assert.equal(repeat2.status, 0);
    assert.equal(JSON.parse(repeat2.stdout.trim()).continue, true);

    // Meanwhile --strict mode stays 100% fail-closed (exit 1 on tripped breaker)
    const strictWhileTripped = runStop(null, ['--strict', '--task-id', 'stop-test']);
    assert.equal(strictWhileTripped.status, 1);

    // Edit repo file (still failing) -> automatically re-arms and exits 2!
    fs.writeFileSync(path.join(dir, 'src.txt'), 'broken-v2\n');
    const rearmedFail = runStop({ stop_hook_active: true });
    assert.equal(rearmedFail.status, 2);
    assert.match(rearmedFail.stderr, /Re-armed/);

    // If Claude stops again with stop_hook_active: true and ZERO file edits after rearmedFail -> stays released!
    const activeUnchanged = runStop({ stop_hook_active: true });
    assert.equal(activeUnchanged.status, 0);
    assert.equal(JSON.parse(activeUnchanged.stdout.trim()).continue, true);

    // Fix repo file -> automatically re-arms and passes (exit 0, status PASSED)
    fs.writeFileSync(path.join(dir, 'src.txt'), 'fixed\n');
    const fixedRun = runStop({ stop_hook_active: true });
    assert.equal(fixedRun.status, 0);
    const finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(finalState.status, 'PASSED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #5: Chatty tests (2.5 MB stdout) pass under 32 MB maxBuffer AND slow tests report distinct TIMEOUT without false stall/oscillation', () => {
  const dir = createRealNodeRepo('v131-fix5-');
  try {
    fs.writeFileSync(
      path.join(dir, 'chatty.mjs'),
      `process.stdout.write('X'.repeat(2621440) + '\\nALL_CHATTY_TESTS_PASSED\\n');\nprocess.exit(0);\n`
    );
    fs.writeFileSync(
      path.join(dir, 'slow.mjs'),
      `console.log('starting slow suite...');\nsetTimeout(() => process.exit(0), 5000);\n`
    );
    minimalRepo(dir);

    // 1. Passing test printing 2.5 MB to stdout MUST exit 0 (never ENOBUFS / maxBuffer error!)
    const chatty = spawnSync('node', ['.harness/verify-loop.mjs', '--strict', '--task-id', 'chatty'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node chatty.mjs' },
      encoding: 'utf8',
    });
    assert.equal(chatty.status, 0, `2.5 MB stdout test must exit 0, stderr:\n${chatty.stderr}`);

    // 2. Slow test exceeding HARNESS_VERIFY_TIMEOUT_MS=200 reports distinct TIMEOUT in --strict mode
    const slowStrict = spawnSync('node', ['.harness/verify-loop.mjs', '--strict', '--task-id', 'slow-strict'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node slow.mjs', HARNESS_VERIFY_TIMEOUT_MS: '200' },
      encoding: 'utf8',
    });
    assert.equal(slowStrict.status, 1);
    assert.match(slowStrict.stderr, /TIMEOUT/);
    assert.doesNotMatch(slowStrict.stderr, /oscillating|stalled/i);
    const strictState = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/loop-state.slow-strict.json'), 'utf8')
    );
    assert.equal(strictState.status, 'TIMEOUT');
    assert.equal(strictState.exitReason, 'TIMEOUT');

    // 3. Slow test in --claude-stop-adapter reports TIMEOUT via stdout JSON and stays released on unchanged tree
    const slowStop = spawnSync(
      'node',
      ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--task-id', 'slow-stop'],
      {
        cwd: dir,
        env: { ...process.env, HARNESS_VERIFY_CMD: 'node slow.mjs', HARNESS_VERIFY_TIMEOUT_MS: '200' },
        encoding: 'utf8',
      }
    );
    assert.equal(slowStop.status, 0);
    const slowStopJson = JSON.parse(slowStop.stdout.trim());
    assert.equal(slowStopJson.continue, true);
    assert.match(slowStopJson.systemMessage, /TIMEOUT/);
    const stopState = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/loop-state.slow-stop.json'), 'utf8')
    );
    assert.equal(stopState.status, 'TIMEOUT');
    assert.equal(stopState.exitReason, 'TIMEOUT');
    assert.ok(stopState.releasedTreeHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #6: Deny rules close all force-push / rm / .env gaps while explicitly allowing --force-with-lease', () => {
  assert.equal(DEFAULT_DENY_RULES.includes('Bash(git push --force*)'), false);

  const mustBlock = [
    'git push --force',
    'git push origin main --force',
    'git push --force origin main',
    'git push origin --force main',
    'git push -f',
    'git push origin main -f',
    'git push -f origin main',
    'git push origin -f main',
    'rm -rf Content',
    'rm -fr build/',
    'git reset --hard',
    'git reset --hard HEAD~1',
    'git clean -fd',
    'git clean -fdx',
    'Read(.env)',
    'Read(.env.local)',
    'Edit(.env)',
    'Edit(.env.production)',
    'Edit(.harness/verify.cmd)',
    'Edit(.harness/verify-loop.mjs)',
    'Edit(.claude/settings.json)',
    'git -C . push --force',
    'git push origin +main',
    'rm -r -f dist',
    'git clean -xdf',
  ];

  for (const probe of mustBlock) {
    assert.equal(
      matchesDenyRule(probe, DEFAULT_DENY_RULES),
      true,
      `Expected DEFAULT_DENY_RULES to BLOCK: ${probe}`
    );
  }

  const mustAllow = [
    'git push --force-with-lease',
    'git push origin main --force-with-lease',
    'git push --force-with-lease origin main',
    'git push origin main',
    'Bash(git push --force-with-lease)',
    'Bash(git push origin main --force-with-lease)',
    'Read(README.md)',
  ];

  for (const probe of mustAllow) {
    assert.equal(
      matchesDenyRule(probe, DEFAULT_DENY_RULES),
      false,
      `Expected DEFAULT_DENY_RULES to ALLOW: ${probe}`
    );
  }
});

test('v1.3.1 Fix #7: Honest scoring blocks empty/stub-test repos from Level 7 100/100 AND `harnesskit prove` actively verifies guards without mutating source files', () => {
  // 1. No-op command detection catches node -e "process.exit(0)" and echo stubs
  assert.equal(isNoopShellCommand('node -e "process.exit(0)"'), true);
  assert.equal(isNoopShellCommand("node -e 'console.log(1)'"), true);
  assert.equal(isNoopShellCommand('echo ok'), true);
  assert.equal(isNoopShellCommand('python3 -c "pass"'), true);
  assert.equal(isNoopShellCommand('node --test'), false);
  assert.equal(isNoopShellCommand('bash products/verify_all.sh'), false);

  // 2. Empty folder with stub test (`node -e "process.exit(0)"`) + full team scaffold MUST NOT hit 100/100 or pass enforced verification
  const stubDir = makeTempDir('v131-fix7-stub-');
  try {
    fs.writeFileSync(
      path.join(stubDir, 'package.json'),
      JSON.stringify({ name: 'empty-stub', scripts: { test: 'node -e "process.exit(0)"' } })
    );
    upgradeRepo(stubDir, { tier: 'team' });
    const stubAudit = auditRepo(stubDir);
    assert.ok(stubAudit.score <= 55, `Stub-test empty repo must score <= 55, got ${stubAudit.score}`);
    assert.ok(stubAudit.maturityLevel <= 4, `Stub-test empty repo must be <= L4, got L${stubAudit.maturityLevel}`);
    assert.equal(stubAudit.enforced.includes('stop_hook_verification'), false);
  } finally {
    fs.rmSync(stubDir, { recursive: true, force: true });
  }

  // 3. Fresh folder with REAL test command but 0 runtime runs / 0 delivered tasks caps at <= 55 and <= L4
  const freshRealDir = createRealNodeRepo('v131-fix7-fresh-');
  try {
    scaffoldRepo(freshRealDir);
    const freshAudit = auditRepo(freshRealDir);
    assert.ok(freshAudit.score <= 55, `Fresh setup-only repo must score <= 55, got ${freshAudit.score}`);
    assert.ok(freshAudit.maturityLevel <= 4, `Fresh setup-only repo must be <= L4, got L${freshAudit.maturityLevel}`);
    assert.ok(freshAudit.warnings.some((w) => /RUNTIME_EVIDENCE_REQUIRED/.test(w)));

    // 4. `harnesskit prove` actively verifies all 3 guards cleanly and leaves zero temporary files behind
    const proveApi = proveRepo(freshRealDir);
    assert.equal(proveApi.passed, true);
    assert.equal(proveApi.passedCount, 3);
    assert.equal(proveApi.totalCount, 3);
    assert.equal(fs.existsSync(path.join(freshRealDir, '.harness/loop-state.prove-probe.json')), false);

    const cliPass = spawnSync('node', [CLI, 'prove', freshRealDir, '--json'], { encoding: 'utf8' });
    assert.equal(cliPass.status, 0, `Expected harnesskit prove to exit 0, stdout:\n${cliPass.stdout}`);
    const cliJson = JSON.parse(cliPass.stdout);
    assert.equal(cliJson.passed, true);
    assert.equal(cliJson.checks.every((c) => c.passed), true);

    // 5. Break deny rules (overbroad --force*) AND legacy Stop hook -> `harnesskit prove` MUST exit 1!
    const brokenSettings = parseJsonc(fs.readFileSync(path.join(freshRealDir, '.claude/settings.json'), 'utf8'));
    brokenSettings.permissions.deny = ['Read(.env)', 'Bash(git push --force*)'];
    brokenSettings.hooks.Stop[0].hooks[0].command = 'node .harness/verify-loop.mjs';
    fs.writeFileSync(path.join(freshRealDir, '.claude/settings.json'), JSON.stringify(brokenSettings, null, 2));

    const cliFail = spawnSync('node', [CLI, 'prove', freshRealDir, '--json'], { encoding: 'utf8' });
    assert.equal(cliFail.status, 1, 'Broken guards MUST cause harnesskit prove to exit 1');
    const failJson = JSON.parse(cliFail.stdout);
    assert.equal(failJson.passed, false);
    assert.equal(failJson.checks.find((c) => c.id === 'DENY_RULES_ACTIVE').passed, false);
    assert.equal(failJson.checks.find((c) => c.id === 'STOP_HOOK_SUBFOLDER_RESOLUTION').passed, false);
  } finally {
    fs.rmSync(freshRealDir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #8: Strict DAG ordering & full-input coverage reject all 5 bad graph shapes, pass valid graphs, and `audit --strict-gates` exits 1 on violations', () => {
  const dir = createRealNodeRepo('v131-fix8-');
  try {
    const assertStrictFails = (name, graph) => {
      const res = validateGraph(graph, { strictGates: true });
      assert.equal(res.valid, false, `Expected bad graph "${name}" to FAIL strictGates`);
      assert.ok(res.errors.length > 0, `Expected errors for bad graph "${name}"`);

      const p = path.join(dir, `${name}.graph.json`);
      fs.writeFileSync(p, JSON.stringify(graph, null, 2));
      const cli = spawnSync('node', [CLI, 'graph', p, '--strict-gates', '--json'], { encoding: 'utf8' });
      assert.equal(cli.status, 1, `Expected CLI graph --strict-gates exit 1 for "${name}", stdout:\n${cli.stdout}`);
    };

    // Bad #1: Review -> Build -> Approval (evaluator ran BEFORE the work)
    assertStrictFails('eval-before-build', {
      nodes: [
        { id: 'review', type: 'evaluator', dependsOn: [] },
        { id: 'build', type: 'task', dependsOn: ['review'] },
        { id: 'approval', type: 'gate', dependsOn: ['build'] },
      ],
    });

    // Bad #2: Build -> Approval -> Review (gate ran BEFORE the evaluator)
    assertStrictFails('gate-before-eval', {
      nodes: [
        { id: 'build', type: 'task', dependsOn: [] },
        { id: 'approval', type: 'gate', dependsOn: ['build'] },
        { id: 'review', type: 'evaluator', dependsOn: ['approval'] },
      ],
    });

    // Bad #3: Reviewed build + Unreviewed branch -> Release (unreviewed input joined AFTER evaluator!)
    assertStrictFails('unreviewed-branch-join', {
      nodes: [
        { id: 'build_a', type: 'task', dependsOn: [] },
        { id: 'review_a', type: 'evaluator', dependsOn: ['build_a'] },
        { id: 'unreviewed_b', type: 'task', dependsOn: [] },
        { id: 'release', type: 'gate', dependsOn: ['review_a', 'unreviewed_b'] },
      ],
    });

    // Bad #4: Single node claiming both freshContext and humanGate (and task with freshContext)
    assertStrictFails('dual-role-single-node', {
      nodes: [
        { id: 'build', type: 'task', dependsOn: [] },
        { id: 'combo', type: 'task', freshContext: true, humanGate: true, dependsOn: ['build'] },
      ],
    });
    assertStrictFails('eval-with-human-gate-flag', {
      nodes: [
        { id: 'build', type: 'task', dependsOn: [] },
        { id: 'combo', type: 'evaluator', freshContext: true, humanGate: true, dependsOn: ['build'] },
      ],
    });

    // Bad #5: Unbounded onFail edge missing positive finite maxRetries in strict mode
    assertStrictFails('unbounded-onfail', {
      nodes: [
        { id: 'build', type: 'task', dependsOn: [] },
        { id: 'verify', type: 'loop', dependsOn: ['build'], onFail: 'build' },
        { id: 'review', type: 'evaluator', dependsOn: ['verify'] },
        { id: 'approval', type: 'gate', dependsOn: ['review'] },
      ],
    });

    // Valid #1: Build -> Evaluator -> Gate
    const validLinear = {
      nodes: [
        { id: 'build', type: 'task', dependsOn: [] },
        { id: 'review', type: 'evaluator', dependsOn: ['build'], onFail: 'build', maxRetries: 2 },
        { id: 'approval', type: 'gate', dependsOn: ['review'] },
      ],
    };
    const linearRes = validateGraph(validLinear, { strictGates: true });
    assert.equal(linearRes.valid, true);
    assert.equal(linearRes.gateReachability.passed, true);

    // Valid #2: Parallel Build A + Build B -> Evaluator -> Gate
    const validParallel = {
      nodes: [
        { id: 'build_a', type: 'task', dependsOn: [] },
        { id: 'build_b', type: 'task', dependsOn: [] },
        { id: 'review', type: 'evaluator', dependsOn: ['build_a', 'build_b'] },
        { id: 'approval', type: 'human_gate', dependsOn: ['review'] },
      ],
    };
    const parallelPath = path.join(dir, 'valid-parallel.graph.json');
    fs.writeFileSync(parallelPath, JSON.stringify(validParallel, null, 2));
    const parallelCli = spawnSync('node', [CLI, 'graph', parallelPath, '--strict-gates', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(parallelCli.status, 0);
    assert.equal(JSON.parse(parallelCli.stdout).valid, true);

    // `audit --strict-gates` exits 1 when repo graph violates strict gates, and 0 when valid
    scaffoldRepo(dir);
    const auditPass = spawnSync('node', [CLI, 'audit', dir, '--strict-gates', '--json'], { encoding: 'utf8' });
    assert.equal(auditPass.status, 0);
    assert.equal(JSON.parse(auditPass.stdout).strictGatesValid, true);

    fs.writeFileSync(
      path.join(dir, '.harness/graph.json'),
      JSON.stringify({
        nodes: [
          { id: 'review', type: 'evaluator', dependsOn: [] },
          { id: 'build', type: 'task', dependsOn: ['review'] },
          { id: 'approval', type: 'gate', dependsOn: ['build'] },
        ],
      })
    );
    const auditFail = spawnSync('node', [CLI, 'audit', dir, '--strict-gates', '--json'], { encoding: 'utf8' });
    assert.equal(auditFail.status, 1, 'audit --strict-gates MUST exit 1 when strictGatesValid is false');
    assert.equal(JSON.parse(auditFail.stdout).strictGatesValid, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #9: computeWorkspaceTreeHash hashes >200 dirty git files without truncation AND includes effective verifyCmd', () => {
  const dir = createRealNodeRepo('v131-fix9-');
  try {
    // Initialize a real git repo with 220 untracked/dirty files so file #219 sits past the old 200-line slice
    execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    for (let i = 0; i < 220; i++) {
      const name = `f-${String(i).padStart(3, '0')}.txt`;
      fs.writeFileSync(path.join(dir, 'files', name), `initial-${i}\n`);
    }

    // 1. convergence.mjs computeWorkspaceTreeHash detects edit to file #219
    const h1 = computeWorkspaceTreeHash(dir);
    fs.writeFileSync(path.join(dir, 'files', 'f-219.txt'), 'edited-219\n');
    const h2 = computeWorkspaceTreeHash(dir);
    assert.notEqual(h1, h2, 'Editing file #219 in a 220-file dirty git repo MUST change treeHash');

    // 2. Generated verify-loop.mjs ALSO detects edit to file #219 AND changes to HARNESS_VERIFY_CMD!
    minimalRepo(dir);
    const runStop = (envExtra = {}) =>
      spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--task-id', 'dirty220'], {
        cwd: dir,
        env: {
          ...process.env,
          HARNESS_MAX_SAME_ERROR: '2',
          HARNESS_VERIFY_CMD: 'node -e "console.error(\'always fail\'); process.exit(1)"',
          ...envExtra,
        },
        encoding: 'utf8',
      });

    assert.equal(runStop().status, 2); // attempt 1
    assert.equal(runStop().status, 0); // attempt 2 -> trips breaker & records releasedTreeHash

    // Unchanged file #219 -> stays released (exit 0)
    assert.equal(runStop().status, 0);

    // Edit file #219 -> MUST change treeHash and RE-ARM (exit 2)!
    fs.writeFileSync(path.join(dir, 'files', 'f-219.txt'), 'edited-again-219\n');
    const afterFile219Edit = runStop();
    assert.equal(afterFile219Edit.status, 2, 'Editing file #219 MUST re-arm tripped breaker');
    assert.match(afterFile219Edit.stderr, /Re-armed/);

    // Trip again, then change HARNESS_VERIFY_CMD -> MUST change treeHash and RE-ARM!
    assert.equal(runStop().status, 0); // trips on attempt 2
    const afterCmdChange = runStop({
      HARNESS_VERIFY_CMD: 'node -e "console.error(\'other fail\'); process.exit(1)"',
    });
    assert.equal(afterCmdChange.status, 2, 'Changing HARNESS_VERIFY_CMD MUST change treeHash and re-arm');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #10: verify-loop.mjs explicitly distinguishes TIMEOUT vs OUTPUT_OVERFLOW vs MISSING_EXECUTABLE vs NONZERO_EXIT', () => {
  const dir = createRealNodeRepo('v131-fix10-');
  try {
    fs.writeFileSync(path.join(dir, 'burst.mjs'), `process.stdout.write('Z'.repeat(65536)); process.exit(0);\n`);
    minimalRepo(dir);

    // 1. OUTPUT_OVERFLOW (triggered cleanly via HARNESS_VERIFY_MAX_BUFFER=1024; never misclassified as TIMEOUT!)
    const overflow = spawnSync('node', ['.harness/verify-loop.mjs', '--strict', '--task-id', 'kind-overflow'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node burst.mjs', HARNESS_VERIFY_MAX_BUFFER: '1024' },
      encoding: 'utf8',
    });
    assert.equal(overflow.status, 1);
    assert.match(overflow.stderr, /OUTPUT_OVERFLOW/);
    assert.doesNotMatch(overflow.stderr, /TIMEOUT/);
    const overflowState = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/loop-state.kind-overflow.json'), 'utf8')
    );
    assert.equal(overflowState.status, 'OUTPUT_OVERFLOW');
    assert.equal(overflowState.exitReason, 'OUTPUT_OVERFLOW');
    assert.equal(overflowState.failureKind, 'OUTPUT_OVERFLOW');

    // 2. MISSING_EXECUTABLE
    const missing = spawnSync('node', ['.harness/verify-loop.mjs', '--strict', '--task-id', 'kind-missing'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'nonexistent_binary_harnesskit_probe_xyz_999' },
      encoding: 'utf8',
    });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /MISSING_EXECUTABLE/);
    const missingState = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/loop-state.kind-missing.json'), 'utf8')
    );
    assert.equal(missingState.failureKind, 'MISSING_EXECUTABLE');

    // 3. NONZERO_EXIT
    const nonzero = spawnSync('node', ['.harness/verify-loop.mjs', '--strict', '--task-id', 'kind-nonzero'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node -e "console.error(\'assertion boom\'); process.exit(1)"' },
      encoding: 'utf8',
    });
    assert.equal(nonzero.status, 2);
    assert.match(nonzero.stderr, /NONZERO_EXIT/);
    const nonzeroState = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/loop-state.kind-nonzero.json'), 'utf8')
    );
    assert.equal(nonzeroState.failureKind, 'NONZERO_EXIT');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.3.1 Fix #11 & #12: MCP protocolVersion negotiation, read-only MCPB manifest.json, and cross-OS reproducible LF .mcpb bundle', () => {
  // 1. Supported protocol versions are echoed back
  for (const v of SUPPORTED_PROTOCOL_VERSIONS) {
    const res = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: v },
    });
    assert.equal(res.result.protocolVersion, v);
  }

  // 2. Unsupported/invented protocol version negotiates to LATEST_PROTOCOL_VERSION (never echoes invented string!)
  const unknown = handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: 'future-not-a-protocol' },
  });
  assert.equal(unknown.result.protocolVersion, LATEST_PROTOCOL_VERSION);
  assert.notEqual(unknown.result.protocolVersion, 'future-not-a-protocol');

  // 3. .gitattributes enforces LF on LICENSE
  const gitattributes = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(gitattributes, /^LICENSE\s+text\s+eol=lf$/m);

  // 4. build-mcpb.mjs builds bit-for-bit reproducible archive whose manifest.json lists ONLY the 4 default read-only tools and LF-normalized text
  const tmpDir = makeTempDir('v131-mcpb-');
  try {
    const out1 = path.join(tmpDir, 'a.mcpb');
    const out2 = path.join(tmpDir, 'b.mcpb');
    const r1 = JSON.parse(execFileSync('node', [path.join(ROOT, 'scripts/build-mcpb.mjs'), out1], { encoding: 'utf8' }));
    const r2 = JSON.parse(execFileSync('node', [path.join(ROOT, 'scripts/build-mcpb.mjs'), out2], { encoding: 'utf8' }));
    assert.equal(r1.sha256, r2.sha256, 'Reproducible .mcpb build must yield identical SHA-256');

    // Parse manifest.json directly out of the ZIP_STORED archive without external unzip binary
    const zipBuf = fs.readFileSync(out1);
    const entries = new Map();
    let offset = 0;
    while (offset + 30 <= zipBuf.length && zipBuf.readUInt32LE(offset) === 0x04034b50) {
      const compSize = zipBuf.readUInt32LE(offset + 18);
      const nameLen = zipBuf.readUInt16LE(offset + 26);
      const extraLen = zipBuf.readUInt16LE(offset + 28);
      const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
      const dataStart = offset + 30 + nameLen + extraLen;
      const data = zipBuf.subarray(dataStart, dataStart + compSize);
      entries.set(name, data);
      offset = dataStart + compSize;
    }

    assert.ok(entries.has('manifest.json'));
    assert.ok(entries.has('LICENSE'));
    // Verify LF-only (zero CRLF bytes) in LICENSE and manifest.json
    assert.equal(entries.get('LICENSE').toString('utf8').includes('\r\n'), false);
    assert.equal(entries.get('manifest.json').toString('utf8').includes('\r\n'), false);

    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    const toolNames = manifest.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [...READ_ONLY_TOOL_NAMES].sort());
    assert.equal(manifest.tools.length, 3);
    assert.equal(toolNames.includes('harness_scaffold_repo'), false);
    assert.equal(toolNames.includes('harness_quickstart_repo'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
