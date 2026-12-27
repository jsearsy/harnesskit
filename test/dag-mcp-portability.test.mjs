import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditRepo, detectRepoStack, formatAuditMarkdown } from '../src/audit.mjs';
import { validateGraph } from '../src/graph.mjs';
import { minimalRepo, quickstartRepo, scaffoldRepo } from '../src/scaffold.mjs';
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

test('Hardening #1: Cyclic graph.json fails audit, exposes Enforced vs. Missing & Configured vs. Verified, and scans nested ICM files', () => {
  const dir = makeTempRepo('core-fix1-');
  try {
    scaffoldRepo(dir);

    const staticBaseline = auditRepo(dir);
    assert.equal(staticBaseline.enforced.length, 4);
    assert.ok(staticBaseline.capabilities.unverified.includes('stop_hook_live_execution'));

    logFailureAttribution(dir, {
      layer: 'graph',
      symptom: 'Verified graph audit baseline',
      fixArtifact: '.harness/graph.json',
    });
    const baseline = auditRepo(dir);
    assert.equal(baseline.passed, true);
    assert.equal(baseline.strictGatesValid, true);
    assert.equal(baseline.capabilities.configuredCount > 0, true);
    assert.ok(baseline.capabilities.verified.includes('dag_acyclicity_and_schema'));
    assert.ok(baseline.capabilities.unverified.includes('stop_hook_live_execution'));

    const md = formatAuditMarkdown(baseline);
    assert.match(md, /Enforced vs\. Missing Capability Summary/);
    assert.match(md, /Enforced \(active guardrails & verified structure\):/);
    assert.match(md, /Configured Only \(conventions or incomplete setup\):/);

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

    const cyclicAudit = auditRepo(dir, { strictGates: true });
    assert.equal(cyclicAudit.strictGatesValid, false);
    assert.equal(cyclicAudit.passed, false);
    assert.equal(cyclicAudit.checks.find((c) => c.id === 'L5_EXECUTION_GRAPH').passed, false);
    assert.equal(cyclicAudit.checks.find((c) => c.id === 'L6_EVALUATOR_AND_GATES').passed, false);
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
  const dir = makeTempRepo('core-fix2-');
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'strict-ci-demo', scripts: { test: 'node -e "console.error(\'FAIL test_order_book\'); process.exit(1)"' } }, null, 2)
    );
    minimalRepo(dir);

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
    assert.equal(s2.status, 1);
    assert.match(s2.stderr, /FAILED_BREAKER_TRIPPED/);

    const s3 = spawnSync('node', ['.harness/verify-loop.mjs'], {
      cwd: dir,
      env: { ...process.env, HARNESS_MAX_SAME_ERROR: '2', HARNESS_MAX_ITERATIONS: '4' },
      encoding: 'utf8',
    });
    assert.equal(s3.status, 1);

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
    assert.equal(c2.status, 0);

    const perTaskStatePath = path.join(dir, '.harness/loop-state.worker-alpha.json');
    assert.ok(fs.existsSync(perTaskStatePath));
    const stateObj = JSON.parse(fs.readFileSync(perTaskStatePath, 'utf8'));
    assert.equal(stateObj.status, 'FAILED_BREAKER_TRIPPED');
    assert.equal(stateObj.taskId, 'worker-alpha');
    assert.ok(stateObj.exitReason && /stalled/.test(stateObj.exitReason));
    assert.ok(stateObj.fingerprint && stateObj.fingerprint.length === 16);
    assert.ok(stateObj.treeHash && stateObj.treeHash.length === 16);

    const b1 = spawnSync('node', ['.harness/verify-loop.mjs', '--claude-stop-adapter'], {
      cwd: dir,
      env: { ...process.env, HARNESS_TASK_ID: 'worker-beta', HARNESS_MAX_SAME_ERROR: '2' },
      encoding: 'utf8',
    });
    assert.equal(b1.status, 2);
    assert.ok(fs.existsSync(path.join(dir, '.harness/loop-state.worker-beta.json')));

    const overrideRun = spawnSync('node', ['.harness/verify-loop.mjs', '--strict'], {
      cwd: dir,
      env: { ...process.env, HARNESS_VERIFY_CMD: 'node -e "process.exit(0)"' },
      encoding: 'utf8',
    });
    assert.equal(overrideRun.status, 0);

    const rustDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-rust-'));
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

test('Hardening #4: Un-gated or side-branch-gated graph fails `graph --strict-gates` (exit 1) while properly downstream-gated graph passes (exit 0)', () => {
  const dir = makeTempRepo('core-fix4-');
  try {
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
    assert.equal(cliFail.status, 1);
    assert.equal(JSON.parse(cliFail.stdout).valid, false);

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
    assert.equal(cliPass.status, 0);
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

  const dir = makeTempRepo('core-fix5-crlf-');
  try {
    quickstartRepo(dir);
    fs.writeFileSync(path.join(dir, '.gitignore'), '.harness/operator.local.json\r\n');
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

test('Hardening #7: Default MCP server runs in read-only mode (3 tools) blocking write tools, and exposes 7 tools ONLY with --allow-writes', async () => {
  const dir = makeTempRepo('core-fix7-');
  try {
    const listReadOnly = handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const roNames = listReadOnly.result.tools.map((t) => t.name).sort();
    assert.deepEqual(roNames, ['harness_audit_repo', 'harness_prove_guards', 'harness_validate_graph']);
    assert.deepEqual(roNames, [...READ_ONLY_TOOL_NAMES].sort());
    assert.equal(roNames.includes('harness_quickstart_repo'), false);
    assert.equal(roNames.includes('harness_scaffold_repo'), false);

    const blockedCall = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'harness_quickstart_repo', arguments: { repoDir: dir } },
    });
    assert.equal(blockedCall.result.isError, true);
    assert.match(blockedCall.result.content[0].text, /read-only MCP mode/i);
    assert.equal(fs.existsSync(path.join(dir, '.harness')), false);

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
    assert.equal(roRes[1].result.tools.length, 3);
    assert.equal(roRes[2].result.isError, true);

    const rwRes = await runMcp(['--allow-writes'], [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'harness_quickstart_repo', arguments: { repoDir: dir } } },
    ]);
    assert.equal(rwRes[0].result.serverInfo.mode, 'read-write');
    assert.equal(rwRes[1].result.tools.length, 7);
    assert.equal(rwRes[2].result.isError, undefined);
    assert.ok(fs.existsSync(path.join(dir, '.harness/verify-loop.mjs')));

    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /buy\.stripe\.com/i);
    assert.doesNotMatch(readme, /\$49/);
    assert.match(readme, /^# HarnessKit/m);
    assert.match(readme, /--minimal/);
    assert.match(readme, /--strict-gates/);
    assert.match(readme, /--allow-writes/);

    if (fs.existsSync(path.join(PROJECT_ROOT, '.harness', 'graph.json'))) {
      const selfAudit = auditRepo(PROJECT_ROOT, { strictGates: true });
      assert.equal(selfAudit.strictGatesValid, true);
      assert.ok(selfAudit.enforced.length >= 3);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
