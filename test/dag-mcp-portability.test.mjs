import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditRepo, detectRepoStack, formatAuditMarkdown } from '../src/audit.mjs';
import { validateGraph } from '../src/graph.mjs';
import { minimalRepo, quickstartRepo, scaffoldRepo, upgradeRepo } from '../src/scaffold.mjs';
import { recordDepartmentOutcome, validateSubharnesses } from '../src/subharness.mjs';
import { exportHudSnapshot } from '../src/snapshot.mjs';
import { READ_ONLY_TOOL_NAMES, handleJsonRpcMessage } from '../src/mcp-server.mjs';
import { logFailureAttribution } from '../src/convergence.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin/harnesskit.mjs');
const PROJECT_ROOT = path.resolve(ROOT, '../..');

function makeTempRepo(prefix = 'harnesskit-hardening-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'test/basic.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('basic', () => assert.equal(2 * 2, 4));\n`
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'sample-sim', scripts: { test: 'node --test' } }, null, 2)
  );
  return dir;
}

test('Hardening #1: Cyclic graph.json fails audit (never 100/100), exposes Configured vs. Verified, and scans nested ICM files', () => {
  const dir = makeTempRepo('tb-fix1-');
  try {
    scaffoldRepo(dir);

    // Static setup alone (0 runtime runs) caps at <= 55/100 and Level <= 4
    const staticBaseline = auditRepo(dir);
    assert.ok(staticBaseline.score <= 55);
    assert.ok(staticBaseline.maturityLevel <= 4);
    assert.ok(staticBaseline.capabilities.unverified.includes('stop_hook_live_execution'));

    // Record real runtime evidence (failure attribution + live verify-loop pass) -> 100/100
    logFailureAttribution(dir, {
      layer: 'graph',
      symptom: 'Verified graph audit baseline',
      fixArtifact: '.harness/graph.json',
    });
    const baseline = auditRepo(dir);
    assert.equal(baseline.score, 100);
    assert.equal(baseline.capabilities.configuredCount > 0, true);
    assert.ok(baseline.capabilities.verified.includes('dag_acyclicity_and_schema'));
    assert.ok(baseline.capabilities.unverified.includes('stop_hook_live_execution'));

    const md = formatAuditMarkdown(baseline);
    assert.match(md, /Configured vs\. Verified Capability Summary/);
    assert.match(md, /Configured \(static presence\):/);
    assert.match(md, /Verified \(structural \/ graph \/ delivered evidence\):/);

    // Inject a 2-node dependency cycle into .harness/graph.json
    fs.writeFileSync(
      path.join(dir, '.harness/graph.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          nodes: [
            { id: 'plan', type: 'task', dependsOn: ['implement'] },
            { id: 'implement', type: 'task', dependsOn: ['plan'] },
            { id: 'fresh_evaluator', type: 'evaluator', role: 'evaluator', freshContext: true, dependsOn: ['implement'] },
            { id: 'release_gate', type: 'gate', dependsOn: ['fresh_evaluator'] },
          ],
        },
        null,
        2
      )
    );

    const cyclicAudit = auditRepo(dir);
    assert.ok(cyclicAudit.score < 100, `Cyclic graph MUST NOT score 100/100 (got ${cyclicAudit.score})`);
    assert.equal(cyclicAudit.checks.find((c) => c.id === 'L5_EXECUTION_GRAPH').passed, false);
    assert.equal(cyclicAudit.checks.find((c) => c.id === 'L6_EVALUATOR_AND_GATES').passed, false);
    assert.equal(cyclicAudit.maturityLevel, 4);
    assert.equal(cyclicAudit.graphValidation.valid, false);
    assert.ok(cyclicAudit.warnings.some((w) => /GRAPH_VALIDATION_FAILED/.test(w)));

    // Nested ICM files (**/CONTEXT.md and .agents/rules/*.md) are scanned for unbacked rule traps
    fs.mkdirSync(path.join(dir, 'crates/engine'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents/rules'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'crates/engine/CONTEXT.md'),
      '# Engine Context Router\nNever edit database migrations without running schema review first.\n'
    );
    fs.writeFileSync(
      path.join(dir, '.agents/rules/formatting.md'),
      '# Formatting Rule\nAlways run rustfmt after every edit to Rust files in this repository.\n'
    );

    const nestedAudit = auditRepo(dir);
    const scannedFiles = nestedAudit.instructionFiles.map((f) => f.file);
    assert.ok(scannedFiles.includes('crates/engine/CONTEXT.md'));
    assert.ok(scannedFiles.includes('.agents/rules/formatting.md'));
    assert.ok(nestedAudit.ruleTraps.some((t) => t.file === 'crates/engine/CONTEXT.md'));
    assert.ok(nestedAudit.ruleTraps.some((t) => t.file === '.agents/rules/formatting.md'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #2: Strict CI verifier ALWAYS exits non-zero on repeated failures/breaker trip; --claude-stop-adapter writes per-task loop-state.<id>.json with FAILED_BREAKER_TRIPPED; Rust does not blindly prepend cargo clippy', () => {
  const dir = makeTempRepo('tb-fix2-');
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'strict-ci-demo', scripts: { test: 'node -e "console.error(\'FAIL test_order_book\'); process.exit(1)"' } }, null, 2)
    );
    minimalRepo(dir);

    // 1. Default / --strict mode MUST NEVER exit 0 across repeated failures or breaker trip!
    const s1 = spawnSync('node', ['.harness/verify-loop.mjs'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.equal(s1.status, 2);

    const s2 = spawnSync('node', ['.harness/verify-loop.mjs', '--strict'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.notEqual(s2.status, 0, 'Strict CI verifier MUST NOT return exit 0 on tripped breaker');
    assert.equal(s2.status, 1);
    assert.match(s2.stderr, /FAILED_BREAKER_TRIPPED/);

    const s3 = spawnSync('node', ['.harness/verify-loop.mjs'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.equal(s3.status, 1, 'Strict CI verifier MUST stay non-zero on repeat runs');

    // 2. Explicit --claude-stop-adapter uses isolated per-task state file loop-state.<taskId>.json
    const c1 = spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--task-id', 'worker-alpha'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.equal(c1.status, 2);

    const c2 = spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter', '--task-id', 'worker-alpha'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.equal(c2.status, 0, 'Explicit --claude-stop-adapter emits single bounded release signal (exit 0)');

    const perTaskStatePath = path.join(dir, '.harness/loop-state.worker-alpha.json');
    assert.ok(fs.existsSync(perTaskStatePath), 'Per-task state file loop-state.worker-alpha.json must exist');
    const stateObj = JSON.parse(fs.readFileSync(perTaskStatePath, 'utf8'));
    assert.equal(stateObj.status, 'FAILED_BREAKER_TRIPPED');
    assert.equal(stateObj.taskId, 'worker-alpha');
    assert.ok(stateObj.exitReason && /stalled/.test(stateObj.exitReason));
    assert.ok(stateObj.fingerprint && stateObj.fingerprint.length === 16);
    assert.ok(stateObj.treeHash && stateObj.treeHash.length === 16);

    // Parallel worker-beta does NOT stomp worker-alpha state
    const b1 = spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter'], {
      cwd: dir,
      env: { ...process.env, HARNESS_TASK_ID: 'worker-beta', HARNESS_MAX_SAME_ERROR: '2' },
      encoding: 'utf8',
    });
    assert.equal(b1.status, 2);
    assert.ok(fs.existsSync(path.join(dir, '.harness/loop-state.worker-beta.json')));

    // 3. HARNESS_VERIFY_CMD override works cleanly
    const overrideRun = spawnSync('node', ['.harness/verify-loop.mjs', '--strict'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node -e "process.exit(0)"' },
      encoding: 'utf8',
    });
    assert.equal(overrideRun.status, 0);

    // 4. Rust repo does NOT blindly prepend `cargo clippy -- -D warnings`
    const rustDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-rust-'));
    try {
      fs.writeFileSync(path.join(rustDir, 'Cargo.toml'), '[package]\nname = "sample_crate"\nversion = "0.1.0"\n');
      const rustStack = detectRepoStack(rustDir);
      assert.equal(rustStack.testCommand, 'cargo test');
      assert.equal(rustStack.lintCommand, null);
      minimalRepo(rustDir);
      const generatedScript = fs.readFileSync(path.join(rustDir, '.harness/verify-loop.mjs'), 'utf8');
      assert.doesNotMatch(generatedScript, /cargo clippy -- -D warnings/);
      assert.match(generatedScript, /HARNESS_VERIFY_CMD/);
      assert.match(generatedScript, /\.harness\/verify\.cmd/);
    } finally {
      fs.rmSync(rustDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #3: 5 synthetic "blocked" tasks in subharness memory report delivered=0 and FAIL L7_RUNTIME_DELEGATION_EVIDENCE', () => {
  const dir = makeTempRepo('tb-fix3-');
  try {
    upgradeRepo(dir, { tier: 'org' });

    // Log 5 synthetic "blocked" outcomes in engineering + 1 "fail" in product — ZERO delivered ("pass") tasks!
    for (let i = 1; i <= 5; i++) {
      const rec = recordDepartmentOutcome(dir, {
        department: 'engineering',
        task: `BLOCKED-${i}: Waiting on venue API keys`,
        outcome: 'blocked',
        lesson: 'Cannot proceed without credentials',
      });
      assert.equal(rec.delivered, 0);
      assert.equal(rec.blocked, i);
      assert.equal(rec.executedTasks, 0);
    }
    recordDepartmentOutcome(dir, {
      department: 'product',
      task: 'FAIL-1: Spec rejected',
      outcome: 'fail',
    });

    const val = validateSubharnesses(dir);
    const eng = val.departments.find((d) => d.department === 'engineering');
    assert.equal(eng.assigned, 5);
    assert.equal(eng.attempted, 0);
    assert.equal(eng.blocked, 5);
    assert.equal(eng.delivered, 0);
    assert.equal(eng.failed, 0);
    assert.equal(eng.executedTasks, 0);
    assert.equal(eng.hasRuntimeDelegationEvidence, false);

    assert.equal(val.checks.L7_RUNTIME_DELEGATION_EVIDENCE.passed, false);
    assert.equal(val.checks.L7_RUNTIME_DELEGATION_EVIDENCE.totalExecutedTasks, 0);
    assert.equal(val.checks.L7_RUNTIME_DELEGATION_EVIDENCE.totals.blocked, 5);
    assert.equal(val.checks.L7_RUNTIME_DELEGATION_EVIDENCE.totals.delivered, 0);
    assert.ok(val.checks.L7_RUNTIME_DELEGATION_EVIDENCE.paperOnlyDepartments.includes('engineering'));

    // auditRepo ALSO fails L7_RUNTIME_DELEGATION_EVIDENCE when only blocked tasks exist
    const audit = auditRepo(dir);
    const delCheck = audit.checks.find((c) => c.id === 'L7_RUNTIME_DELEGATION_EVIDENCE');
    assert.equal(delCheck.passed, false);

    // Independently verified pass increments delivered AND independentlyVerified
    const verifiedPass = recordDepartmentOutcome(dir, {
      department: 'engineering',
      task: 'SHIP-1: Deterministic backtest kernel',
      outcome: 'pass',
      agentId: 'engineering',
      verifiedBy: 'compliance',
    });
    assert.equal(verifiedPass.delivered, 1);
    assert.equal(verifiedPass.independentlyVerified, 1);
    assert.equal(verifiedPass.executedTasks, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #4: Un-gated or side-branch-gated graph fails `graph --strict-gates` (exit 1) while properly downstream-gated graph passes (exit 0)', () => {
  const dir = makeTempRepo('tb-fix4-');
  try {
    // Side-branch gate: `deploy` terminal node bypasses both `side_evaluator` and `side_gate`!
    const sideBranchPath = path.join(dir, 'side-branch.graph.json');
    fs.writeFileSync(
      sideBranchPath,
      JSON.stringify(
        {
          nodes: [
            { id: 'plan', type: 'task', dependsOn: [] },
            { id: 'implement', type: 'task', dependsOn: ['plan'] },
            { id: 'deploy', type: 'task', dependsOn: ['implement'] },
            { id: 'side_evaluator', type: 'evaluator', role: 'evaluator', freshContext: true, dependsOn: ['plan'] },
            { id: 'side_gate', type: 'human_gate', dependsOn: ['side_evaluator'] },
          ],
        },
        null,
        2
      )
    );

    const strictApi = validateGraph(JSON.parse(fs.readFileSync(sideBranchPath, 'utf8')), { strictGates: true });
    assert.equal(strictApi.valid, false);
    assert.equal(strictApi.gateReachability.passed, false);
    assert.deepEqual(strictApi.gateReachability.terminalsBypassingEvaluator, ['deploy']);
    assert.deepEqual(strictApi.gateReachability.terminalsBypassingGate, ['deploy']);

    const cliFail = spawnSync('node', [CLI, 'graph', sideBranchPath, '--strict-gates', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(cliFail.status, 1, 'Side-branch-gated graph MUST exit 1 under --strict-gates');
    const failJson = JSON.parse(cliFail.stdout);
    assert.equal(failJson.valid, false);

    // Floating completely disconnected gate MUST also fail
    const floatingGate = validateGraph(
      {
        nodes: [
          { id: 'build', type: 'task', dependsOn: [] },
          { id: 'ship', type: 'task', dependsOn: ['build'] },
          { id: 'orphan_gate', type: 'gate', dependsOn: [] },
        ],
      },
      { strictGates: true }
    );
    assert.equal(floatingGate.valid, false);
    assert.deepEqual(floatingGate.gateReachability.disconnectedGates, ['orphan_gate']);

    // Properly downstream-gated graph (terminal `deploy` downstream of `evaluator` -> `human_gate`) MUST pass (exit 0)
    const goodPath = path.join(dir, 'gated.graph.json');
    fs.writeFileSync(
      goodPath,
      JSON.stringify(
        {
          nodes: [
            { id: 'plan', type: 'task', dependsOn: [] },
            { id: 'implement', type: 'task', dependsOn: ['plan'] },
            { id: 'review', type: 'evaluator', role: 'evaluator', freshContext: true, dependsOn: ['implement'] },
            { id: 'approval', type: 'human_gate', dependsOn: ['review'] },
            { id: 'deploy', type: 'task', dependsOn: ['approval'] },
          ],
        },
        null,
        2
      )
    );

    const cliPass = spawnSync('node', [CLI, 'graph', goodPath, '--strict-gates', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(cliPass.status, 0, `Properly gated graph must exit 0, stdout:\n${cliPass.stdout}`);
    const passJson = JSON.parse(cliPass.stdout);
    assert.equal(passJson.valid, true);
    assert.equal(passJson.gateReachability.passed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #5: CRLF (\\r\\n) skill frontmatter & gitattributes portability pass identically to LF', () => {
  const gitattributes = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(gitattributes, /\*\.mjs\s+text\s+eol=lf/);
  assert.match(gitattributes, /\*\.md\s+text\s+eol=lf/);

  const lfSkill = fs
    .readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8')
    .replace(/\r\n/g, '\n');
  const crlfSkill = lfSkill.replace(/\n/g, '\r\n');

  assert.match(lfSkill, /^---\nname:\s*harness-loop-graph-architect\ndescription:/);
  assert.match(crlfSkill.replace(/\r\n/g, '\n'), /^---\nname:\s*harness-loop-graph-architect\ndescription:/);

  // Also confirm auditRepo handles CRLF CLAUDE.md and CRLF .gitignore identically to LF
  const dir = makeTempRepo('tb-fix5-crlf-');
  try {
    quickstartRepo(dir);
    fs.writeFileSync(path.join(dir, '.gitignore'), '.harness/operator.local.json\r\n.harness/hud-snapshot.json\r\n');
    fs.writeFileSync(
      path.join(dir, 'CLAUDE.md'),
      '# Rules\r\nNever read .env files.\r\nAlways run tests before finishing.\r\nNever force push.\r\n'
    );
    fs.writeFileSync(path.join(dir, '.harness/operator.local.json'), '{"interactionStyle":"concise"}\r\n');

    const report = auditRepo(dir);
    assert.equal(report.checks.find((c) => c.id === 'L2_NO_PERSONAL_LEAK').passed, true);
    assert.equal(report.ruleTraps.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #6: Default snapshot omits raw synthetic lesson/URL/issue secrets unless --include-lessons is passed', () => {
  const dir = makeTempRepo('tb-fix6-');
  const LESSON_SECRET = 'INTERNAL_SAMPLE_ALPHA_STRATEGY_https://internal.broker.local/desk/991';
  const FAILURE_SECRET = 'PRIVATE_STACK_TRACE_https://staging.internal/secret-endpoint';
  try {
    upgradeRepo(dir, { tier: 'org' });
    recordDepartmentOutcome(dir, {
      department: 'engineering',
      task: 'CDR-20261227-008: Harden execution engine',
      outcome: 'pass',
      lesson: LESSON_SECRET,
      nextRule: 'Never expose internal broker URLs',
      agentId: 'engineering',
      verifiedBy: 'compliance',
    });
    logFailureAttribution(dir, {
      layer: 'loop',
      taskId: 'CDR-20261227-008',
      symptom: FAILURE_SECRET,
      rootCause: 'Confidential broker timeout',
    });

    // 1. Default snapshot (allowlist-only) MUST omit both raw lesson and raw failure prose!
    const defaultRes = exportHudSnapshot(dir, { writeFile: false });
    const defaultRaw = JSON.stringify(defaultRes.snapshot);
    assert.equal(defaultRes.exportPolicy, 'allowlist-only');
    assert.equal(defaultRaw.includes(LESSON_SECRET), false, 'Default snapshot MUST omit raw lesson/URL prose');
    assert.equal(defaultRaw.includes(FAILURE_SECRET), false, 'Default snapshot MUST omit raw failure issue/symptom prose');
    assert.ok(defaultRes.snapshot.cdrIds.includes('CDR-20261227-008'));
    assert.equal(defaultRes.snapshot.totals.delivered, 1);
    assert.equal(defaultRes.snapshot.totals.independentlyVerified, 1);

    // 2. CLI default snapshot also omits raw secrets; CLI --include-lessons opts in explicitly
    const cliDefault = execFileSync('node', [CLI, 'snapshot', dir, '--stdout'], { encoding: 'utf8' });
    assert.equal(cliDefault.includes(LESSON_SECRET), false);
    assert.equal(cliDefault.includes(FAILURE_SECRET), false);

    const cliWithLessons = execFileSync('node', [CLI, 'snapshot', dir, '--stdout', '--include-lessons'], {
      encoding: 'utf8',
    });
    assert.equal(cliWithLessons.includes(LESSON_SECRET), true);
    assert.equal(cliWithLessons.includes(FAILURE_SECRET), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hardening #7: Default MCP server runs in read-only mode blocking write tools, and exposes write tools ONLY with --allow-writes', async () => {
  const dir = makeTempRepo('tb-fix7-');
  try {
    // 1. Direct JSON-RPC read-only default check
    const listReadOnly = handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const roNames = listReadOnly.result.tools.map((t) => t.name).sort();
    assert.deepEqual(roNames, [...READ_ONLY_TOOL_NAMES].sort());
    assert.equal(roNames.includes('harness_quickstart_repo'), false);
    assert.equal(roNames.includes('harness_scaffold_repo'), false);

    // Calling a write tool in default read-only mode MUST return an error and NOT touch disk!
    const blockedCall = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'harness_quickstart_repo', arguments: { repoDir: dir } },
    });
    assert.equal(blockedCall.result.isError, true);
    assert.match(blockedCall.result.content[0].text, /read-only MCP mode/i);
    assert.equal(fs.existsSync(path.join(dir, '.harness')), false);

    // Calling harness_export_snapshot with writeFile=true in read-only mode MUST also be blocked!
    const blockedSnapWrite = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'harness_export_snapshot', arguments: { repoDir: dir, writeFile: true } },
    });
    assert.equal(blockedSnapWrite.result.isError, true);
    assert.equal(fs.existsSync(path.join(dir, '.harness/hud-snapshot.json')), false);

    // Calling harness_export_snapshot without writeFile in read-only mode succeeds in-memory with written=false
    const safeSnap = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'harness_export_snapshot', arguments: { repoDir: dir } },
    });
    assert.equal(safeSnap.result.isError, undefined);
    const parsedSnap = JSON.parse(safeSnap.result.content[0].text);
    assert.equal(parsedSnap.written, false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/hud-snapshot.json')), false);

    // 2. Spawned CLI `harnesskit mcp` defaults to read-only (4 tools)
    const runMcp = (cliArgs, reqs) =>
      new Promise((resolve, reject) => {
        const child = spawn('node', [CLI, 'mcp', ...cliArgs], { stdio: ['pipe', 'pipe', 'pipe'] });
        const out = [];
        let buf = '';
        child.stdout.on('data', (c) => {
          buf += c.toString('utf8');
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const l of lines) if (l.trim()) out.push(JSON.parse(l));
        });
        for (const r of reqs) child.stdin.write(JSON.stringify(r) + '\n');
        child.stdin.end();
        child.on('close', () => resolve(out));
        child.on('error', reject);
      });

    const roRes = await runMcp([], [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'harness_scaffold_repo', arguments: { repoDir: dir } } },
    ]);
    assert.equal(roRes[0].result.serverInfo.mode, 'read-only');
    assert.equal(roRes[1].result.tools.length, READ_ONLY_TOOL_NAMES.size);
    assert.equal(roRes[2].result.isError, true);

    // 3. Spawned CLI `harnesskit mcp --allow-writes` enables all 11 tools and allows scaffolding
    const rwRes = await runMcp(['--allow-writes'], [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'harness_quickstart_repo', arguments: { repoDir: dir } } },
    ]);
    assert.equal(rwRes[0].result.serverInfo.mode, 'read-write');
    assert.equal(rwRes[1].result.tools.length, 11);
    assert.equal(rwRes[2].result.isError, undefined);
    assert.ok(fs.existsSync(path.join(dir, '.harness/verify-loop.mjs')));

    // 4. --preset flywheel-org scaffolds full 6-dept org while README retires $49 Stripe pitch
    const orgDir = makeTempRepo('tb-flywheel-org-');
    try {
      const initOrgOut = execFileSync('node', [CLI, 'init', orgDir, '--preset', 'flywheel-org'], { encoding: 'utf8' });
      const orgJson = JSON.parse(initOrgOut);
      assert.equal(orgJson.tier, 'org');
      assert.ok(fs.existsSync(path.join(orgDir, '.harness/subharnesses/ceo/config.json')));
      assert.ok(fs.existsSync(path.join(orgDir, 'docs/executive/PROPOSAL_TEMPLATE.md')));
    } finally {
      fs.rmSync(orgDir, { recursive: true, force: true });
    }

    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /buy\.stripe\.com/i);
    assert.doesNotMatch(readme, /\$49/);
    assert.match(readme, /^# HarnessKit/m);
    assert.match(readme, /--minimal/);
    assert.match(readme, /--strict-gates/);
    assert.match(readme, /--allow-writes/);

    // 5. Optional parent monorepo self-audit (when running inside a Level-7 host workspace)
    if (fs.existsSync(path.join(PROJECT_ROOT, '.harness', 'subharnesses'))) {
      const selfAudit = auditRepo(PROJECT_ROOT);
      assert.equal(selfAudit.score, 100);
      assert.equal(selfAudit.maturityLevel, 7);
      const selfSub = validateSubharnesses(PROJECT_ROOT);
      assert.equal(selfSub.valid, true);
      assert.equal(selfSub.score, 100);
      assert.equal(selfSub.departmentCount, 6);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
