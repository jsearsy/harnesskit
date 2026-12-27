import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditRepo, formatAuditMarkdown, formatAuditSummary } from '../src/audit.mjs';
import {
  formatQuickstartSummary,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from '../src/scaffold.mjs';
import { validateGraph, validateGraphFile } from '../src/graph.mjs';
import { logFailureAttribution, recordLoopIteration } from '../src/convergence.mjs';
import {
  COORDINATOR_MAX_BYTES,
  CSUITE_DEPARTMENTS,
  DEFAULT_DEPARTMENTS,
  HUMAN_GATE_DEFAULTS,
  ICM_MAX_CONTEXT_BYTES,
  buildDepartmentConfig,
  buildDepartmentContextMd,
  buildNativeAgentMd,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from '../src/subharness.mjs';
import {
  DEFAULT_SNAPSHOT_REL_PATH,
  SNAPSHOT_SCHEMA_VERSION,
  exportHudSnapshot,
  formatSnapshotSummary,
  isHudSnapshotIgnored,
} from '../src/snapshot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-test-'));
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'test/smoke.test.mjs'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('smoke', () => assert.equal(1 + 1, 2));\n`
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      { name: 'demo-app', scripts: { test: 'node --test', lint: 'node --check test/smoke.test.mjs' } },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(dir, 'CLAUDE.md'),
    '# Guidelines\nNever read .env files.\nAlways run tests before finishing.\nNever force push to main.\n'
  );
  return dir;
}

test('auditRepo flags non-deterministic CLAUDE.md rule traps and scaffoldRepo upgrades repo to Level 7 (100/100) once runtime evidence is recorded', () => {
  const dir = makeTempRepo();
  try {
    const before = auditRepo(dir);
    assert.equal(before.maturityLevel, 1);
    assert.equal(before.ruleTraps.length, 3);
    assert.ok(before.score < 20);

    const mdBefore = formatAuditMarkdown(before);
    assert.match(mdBefore, /Non-Deterministic Rule Traps/);
    assert.match(mdBefore, /TokenGuard IDE/);

    const scaffoldRes = scaffoldRepo(dir);
    assert.equal(scaffoldRes.written.length, 8);
    assert.ok(scaffoldRes.written.includes('.gitignore'));
    assert.equal(isHudSnapshotIgnored(dir), true);

    // Honest scoring: static setup files alone cap at Level <= 4 and score <= 55
    const afterStatic = auditRepo(dir);
    assert.ok(afterStatic.maturityLevel <= 4);
    assert.ok(afterStatic.score <= 55);
    assert.equal(afterStatic.ruleTraps.length, 0);

    // Generated graph must be 100% valid with parallel Wave 2
    const graphRes = validateGraphFile(path.join(dir, '.harness/graph.json'));
    assert.equal(graphRes.valid, true);
    assert.equal(graphRes.errors.length, 0);
    assert.equal(graphRes.warnings.length, 0);
    assert.deepEqual(graphRes.waves[1], ['implement', 'write_tests']);
    assert.match(graphRes.mermaid, /^flowchart LR/);

    // Generated verify-loop.mjs must execute and exit 0 against passing test script
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });
    logFailureAttribution(dir, {
      layer: 'harness',
      symptom: 'Initial audit smoke failure recorded',
      fixArtifact: '.claude/settings.json',
    });

    // With verified runtime execution + failure attribution record -> 100/100 Level 7
    const afterVerified = auditRepo(dir);
    assert.equal(afterVerified.maturityLevel, 7);
    assert.equal(afterVerified.score, 100);
    assert.equal(afterVerified.ruleTraps.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2 quickstart scaffolds ONLY Day-1 L4 Starter Pack with zero clutter and plain-English summary', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');

    const res = quickstartRepo(dir);
    assert.equal(res.tier, 'starter');
    assert.equal(res.before.maturityLevel, 1);
    assert.equal(res.after.maturityLevel, 4);
    assert.ok(res.after.score <= 55);
    assert.equal(res.after.ruleTrapCount, 0);

    // Running verify-loop.mjs proves live execution and lifts L4 starter score to 70/100
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });
    const afterRun = auditRepo(dir);
    assert.equal(afterRun.maturityLevel, 4);
    assert.equal(afterRun.score, 70);

    // Exact Day-1 starter artifacts exist
    assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/verify-loop.mjs')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/progress.md')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/operator.local.json.example')));

    // No L5-L7 clutter dumped on Day 1
    assert.equal(fs.existsSync(path.join(dir, '.harness/graph.json')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/features.json')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/failure-log.jsonl')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/subharnesses')), false);

    // .gitignore updated non-destructively with .harness/operator.local.json and .harness/hud-snapshot.json
    const gi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.match(gi, /node_modules\//);
    assert.match(gi, /\.harness\/operator\.local\.json/);
    assert.match(gi, /\.harness\/hud-snapshot\.json/);

    // Example personal config is strictly Tier-1 universal (no hardcoded founder names)
    const exampleCfg = JSON.parse(fs.readFileSync(path.join(dir, '.harness/operator.local.json.example'), 'utf8'));
    assert.equal(exampleCfg.interactionStyle, 'interactive');
    assert.equal(exampleCfg.confirmBeforeDestructive, true);
    assert.doesNotMatch(JSON.stringify(exampleCfg), /hypnotic|jason|jsearsy/i);

    // Plain-English 60-second summary + dead-simple 3-way Visual HUD quickstart
    const summary = formatQuickstartSummary(res);
    assert.match(summary, /Level 1 .* -> Level 4/);
    assert.match(summary, /harnesskit upgrade --tier team/);
    assert.match(summary, /Option 1 \(Easiest — Local Laptop\)/);
    assert.match(summary, /Pick Local Folder/);
    assert.match(summary, /Option 2 \(Remote VM \/ No Tokens\)/);
    assert.match(summary, /harnesskit snapshot/);
    assert.match(summary, /\.harness\/hud-snapshot\.json/);
    assert.match(summary, /Import Snapshot/);
    assert.match(summary, /Option 3 \(GitHub Live Sync\)/);
    assert.match(summary, /owner\/repo/);
    assert.match(summary, /browser-local read-only GitHub PAT/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2 progressive upgrade promotes L4 -> L6 (team) -> L7 (org) without clobbering customized files', () => {
  const dir = makeTempRepo();
  try {
    quickstartRepo(dir);
    // Run verify-loop once to record live execution proof
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });

    // Customize starter files before upgrading
    const customProgress = '# Custom Team Progress\n- Keep my custom notes!\n';
    fs.writeFileSync(path.join(dir, '.harness/progress.md'), customProgress);

    // Promote L4 -> L6 Team
    const teamRes = upgradeRepo(dir, { tier: 'team' });
    assert.equal(teamRes.tier, 'team');
    assert.equal(teamRes.after.maturityLevel, 6);
    assert.equal(teamRes.after.score, 90);

    // Customized progress.md was preserved (skipped)
    assert.equal(fs.readFileSync(path.join(dir, '.harness/progress.md'), 'utf8'), customProgress);
    assert.ok(teamRes.skipped.includes('.harness/progress.md'));

    // Team artifacts + native builder & read-only reviewer agents created
    assert.ok(fs.existsSync(path.join(dir, '.harness/features.json')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/init.sh')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/graph.json')));
    const builderMd = fs.readFileSync(path.join(dir, '.claude/agents/builder.md'), 'utf8').replace(/\r\n/g, '\n');
    const reviewerMd = fs.readFileSync(path.join(dir, '.claude/agents/reviewer.md'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(builderMd, /^---\nname: builder\n/);
    assert.match(reviewerMd, /^---\nname: reviewer\n/);
    assert.match(reviewerMd, /disallowedTools:.*Edit.*Write.*Bash/);

    // Promote L6 -> L7 Org (before delivered outcomes / failure record, honest cap applies)
    const orgRes = upgradeRepo(dir, { tier: 'org' });
    assert.equal(orgRes.tier, 'org');
    assert.ok(orgRes.after.maturityLevel <= 4);
    assert.ok(orgRes.after.score <= 55);
    assert.ok(fs.existsSync(path.join(dir, '.harness/failure-log.jsonl')));

    // Record a real delivered outcome + failure attribution -> reaches Level 7 (100/100)
    recordDepartmentOutcome(dir, {
      department: 'engineering',
      task: 'SHIP-001: Verified progressive org rollout',
      outcome: 'pass',
      agentId: 'engineering',
      delegatedBy: 'coordinator',
    });
    logFailureAttribution(dir, {
      layer: 'harness',
      symptom: 'Captured initial guardrail attribution',
      fixArtifact: '.claude/settings.json',
    });
    const orgVerified = auditRepo(dir);
    assert.equal(orgVerified.maturityLevel, 7);
    assert.equal(orgVerified.score, 100);

    // All 5 departments + native .claude/agents/<dept>.md + <1 KB coordinator contract
    for (const dept of DEFAULT_DEPARTMENTS) {
      assert.ok(fs.existsSync(path.join(dir, `.harness/subharnesses/${dept}/config.json`)));
      assert.ok(fs.existsSync(path.join(dir, `.claude/agents/${dept}.md`)));
    }
    const contractPath = path.join(dir, '.harness/coordinator-contract.md');
    assert.ok(fs.existsSync(contractPath));
    const contractBytes = Buffer.byteLength(fs.readFileSync(contractPath, 'utf8'), 'utf8');
    assert.ok(contractBytes <= COORDINATOR_MAX_BYTES, `coordinator-contract.md is ${contractBytes} bytes (> ${COORDINATOR_MAX_BYTES})`);

    // Customized progress.md STILL untouched after org upgrade
    assert.equal(fs.readFileSync(path.join(dir, '.harness/progress.md'), 'utf8'), customProgress);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2 L2_NO_PERSONAL_LEAK flags un-gitignored .harness/operator.local.json and passes once gitignored', () => {
  const dir = makeTempRepo();
  try {
    quickstartRepo(dir);
    // Remove .gitignore and create personal operator.local.json
    fs.rmSync(path.join(dir, '.gitignore'));
    fs.writeFileSync(
      path.join(dir, '.harness/operator.local.json'),
      JSON.stringify({ schemaVersion: '1.0.0', interactionStyle: 'concise', confirmBeforeDestructive: true })
    );

    const leaked = auditRepo(dir);
    const leakCheck = leaked.checks.find((c) => c.id === 'L2_NO_PERSONAL_LEAK');
    assert.equal(leakCheck.passed, false);
    assert.equal(leaked.maturityLevel, 1); // Blocked at L2 until gitignored
    assert.ok(leaked.warnings.some((w) => /L2_NO_PERSONAL_LEAK/.test(w)));

    // Restore .gitignore entry -> clean L4 again
    fs.writeFileSync(path.join(dir, '.gitignore'), '.harness/operator.local.json\n');
    const fixed = auditRepo(dir);
    const fixedCheck = fixed.checks.find((c) => c.id === 'L2_NO_PERSONAL_LEAK');
    assert.equal(fixedCheck.passed, true);
    assert.equal(fixed.maturityLevel, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateGraph detects dependency cycles and missing onFail maxRetries', () => {
  const cyclic = validateGraph({
    nodes: [
      { id: 'a', type: 'task', dependsOn: ['b'] },
      { id: 'b', type: 'task', dependsOn: ['a'] },
    ],
  });
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.errors.some((e) => /cycle/i.test(e)));

  const unbounded = validateGraph({
    nodes: [
      { id: 'code', type: 'task', dependsOn: [] },
      { id: 'check', type: 'loop', dependsOn: ['code'], onFail: 'code' },
    ],
  });
  assert.equal(unbounded.valid, true);
  assert.ok(unbounded.warnings.some((w) => /maxRetries/i.test(w)));
});

test('recordLoopIteration trips circuit-breaker on stalled and oscillating failures, and resets on pass', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-conv-'));
  try {
    const r1 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'TypeError: x is undefined at 12ms' });
    assert.equal(r1.status, 'converging');
    assert.equal(r1.shouldContinue, true);

    const r2 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'TypeError: x is undefined at 19ms' });
    assert.equal(r2.status, 'converging');

    const r3 = recordLoopIteration(dir, { command: 'npm test', exitCode: 1, output: 'TypeError: x is undefined at 25ms' });
    assert.equal(r3.status, 'stalled');
    assert.equal(r3.circuitBreakerTripped, true);
    assert.equal(r3.shouldContinue, false);

    // Passing resets state
    const pass = recordLoopIteration(dir, { command: 'npm test', exitCode: 0 });
    assert.equal(pass.status, 'passed');

    // A -> B -> A -> B oscillation
    recordLoopIteration(dir, { command: 'tsc', exitCode: 1, output: 'Error A' });
    recordLoopIteration(dir, { command: 'tsc', exitCode: 1, output: 'Error B' });
    recordLoopIteration(dir, { command: 'tsc', exitCode: 1, output: 'Error A' });
    const osc = recordLoopIteration(dir, { command: 'tsc', exitCode: 1, output: 'Error B' });
    assert.equal(osc.status, 'oscillating');
    assert.equal(osc.circuitBreakerTripped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('logFailureAttribution writes JSONL and aggregates layer counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-log-'));
  try {
    logFailureAttribution(dir, { layer: 'harness', symptom: 'Agent edited .env', fixArtifact: '.claude/settings.json' });
    const res = logFailureAttribution(dir, { layer: 'loop', symptom: 'Infinite retry on lint', fixArtifact: '.harness/verify-loop.mjs' });
    assert.equal(res.totalLogged, 2);
    assert.equal(res.layerCounts.harness, 1);
    assert.equal(res.layerCounts.loop, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude plugin manifests and bundled skill adhere to 2026 schema and strict directory keys', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  const market = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const dirPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/.claude-plugin/plugin.json'), 'utf8'));
  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  const skill = fs
    .readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8')
    .replace(/\r\n/g, '\n');

  assert.equal(plugin.name, 'harnesskit');
  assert.equal(plugin.version, '1.3.1');
  assert.equal(market.plugins[0].name, 'harnesskit');
  assert.equal(market.plugins[0].version, '1.3.1');
  assert.equal(dirPlugin.name, 'repo-harness-architect');
  assert.equal(dirPlugin.displayName, 'Repo Harness & Loop-Graph Architect');
  assert.equal(dirPlugin.version, '1.2.3');
  assert.deepEqual(Object.keys(dirPlugin).sort(), [
    'author',
    'description',
    'displayName',
    'homepage',
    'icon',
    'keywords',
    'license',
    'name',
    'repository',
    'version',
  ]);
  assert.ok(fs.existsSync(path.join(ROOT, 'plugin/commands/quickstart.md')));
  assert.equal(mcp.mcpServers.harnesskit.command, 'node');
  assert.match(skill, /^---\nname:\s*harness-loop-graph-architect\ndescription:/);
});

test('stdio MCP server v1.3.0 with --allow-writes exposes all 11 tools including harness_quickstart_repo, harness_upgrade_tier, and harness_export_snapshot', async () => {
  const dir = makeTempRepo();
  try {
    const child = spawn('node', [path.join(ROOT, 'bin/harnesskit.mjs'), 'mcp', '--allow-writes'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
    });

    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'harness_quickstart_repo', arguments: { repoDir: dir } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'harness_upgrade_tier', arguments: { repoDir: dir, tier: 'team' } },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'harness_export_snapshot', arguments: { repoDir: dir, repoName: 'acme/private-demo' } },
      },
    ];
    for (const r of reqs) {
      child.stdin.write(JSON.stringify(r) + '\n');
    }
    child.stdin.end();

    await new Promise((resolve, reject) => {
      child.on('close', resolve);
      child.on('error', reject);
    });

    assert.equal(responses.length, 5);
    assert.equal(responses[0].result.serverInfo.name, 'harnesskit');
    assert.equal(responses[0].result.serverInfo.version, '1.3.1');
    assert.equal(responses[0].result.serverInfo.mode, 'read-write');
    assert.equal(responses[1].result.tools.length, 11);
    const toolNames = responses[1].result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('harness_quickstart_repo'));
    assert.ok(toolNames.includes('harness_upgrade_tier'));
    assert.ok(toolNames.includes('harness_export_snapshot'));

    const qsPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(qsPayload.tier, 'starter');
    assert.equal(qsPayload.after.maturityLevel, 4);

    const upPayload = JSON.parse(responses[3].result.content[0].text);
    assert.equal(upPayload.tier, 'team');
    // Static setup caps at L4 until runtime verification runs
    assert.equal(upPayload.after.maturityLevel, 4);

    const snapPayload = JSON.parse(responses[4].result.content[0].text);
    assert.equal(snapPayload.written, true);
    assert.equal(snapPayload.snapshotGitignored, true);
    assert.equal(snapPayload.snapshot.repoName, 'acme/private-demo');
    assert.equal(snapPayload.snapshot.maturityLevel, 4);
    assert.ok(fs.existsSync(path.join(dir, DEFAULT_SNAPSHOT_REL_PATH)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2 subharnesses include product dept, native .claude/agents/<dept>.md, and enforce runtime delegation checks', () => {
  const dir = makeTempRepo();
  try {
    upgradeRepo(dir, { tier: 'org' });

    // Confirm product department boundaries
    const productCfg = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/subharnesses/product/config.json'), 'utf8')
    );
    assert.deepEqual(productCfg.permissions.allowedPaths, ['docs/PRDs/**', '.harness/subharnesses/product/**']);
    assert.equal(productCfg.permissions.readOnlyOnCode, true);
    assert.ok(productCfg.permissions.deniedPaths.some((p) => p.includes('.env')));

    // Right after init: structurally valid, native agents present, but paper-only delegation warning fires
    const initialVal = validateSubharnesses(dir);
    assert.equal(initialVal.valid, true);
    assert.equal(initialVal.departmentCount, 5);
    assert.equal(initialVal.checks.L7_NATIVE_AGENTS_PRESENT.passed, true);
    assert.equal(initialVal.checks.L7_RUNTIME_DELEGATION_EVIDENCE.passed, false);
    assert.equal(initialVal.checks.L7_RUNTIME_DELEGATION_EVIDENCE.paperOnlyDepartments.length, 5);
    assert.ok(initialVal.warnings.some((w) => /Paper-only sub-harness/.test(w)));

    // Audit also surfaces paper-only delegation warning and caps score/level until outcomes are delivered
    const auditBeforeLog = auditRepo(dir);
    assert.ok(auditBeforeLog.maturityLevel <= 4);
    assert.ok(auditBeforeLog.score <= 55);
    const delCheckBefore = auditBeforeLog.checks.find((c) => c.id === 'L7_RUNTIME_DELEGATION_EVIDENCE');
    assert.equal(delCheckBefore.passed, false);

    // Log real delegated outcomes for all 5 departments + failure attribution -> 100/100 and 0 warnings
    logFailureAttribution(dir, {
      layer: 'harness',
      symptom: 'Captured baseline failure attribution for Level 7 check',
      fixArtifact: '.claude/settings.json',
    });
    for (const dept of DEFAULT_DEPARTMENTS) {
      const logged = recordDepartmentOutcome(dir, {
        department: dept,
        task: `Real ${dept} deliverable`,
        outcome: 'pass',
        metricDelta: '+1 verified',
        lesson: `Verified ${dept} delegated execution`,
        agentId: dept,
        delegatedBy: 'coordinator',
      });
      assert.equal(logged.recorded.agentId, dept);
      assert.equal(logged.recorded.delegatedBy, 'coordinator');
      assert.equal(logged.executedTasks, 1);
    }

    const afterLogVal = validateSubharnesses(dir);
    assert.equal(afterLogVal.valid, true);
    assert.equal(afterLogVal.score, 100);
    assert.equal(afterLogVal.checks.L7_RUNTIME_DELEGATION_EVIDENCE.passed, true);
    assert.equal(afterLogVal.checks.L7_RUNTIME_DELEGATION_EVIDENCE.totalExecutedTasks, 5);
    assert.equal(afterLogVal.warnings.length, 0);

    const auditAfterLog = auditRepo(dir);
    assert.equal(auditAfterLog.maturityLevel, 7);
    assert.equal(auditAfterLog.score, 100);
    const delCheckAfter = auditAfterLog.checks.find((c) => c.id === 'L7_RUNTIME_DELEGATION_EVIDENCE');
    assert.equal(delCheckAfter.passed, true);

    // Delete native .claude/agents/product.md -> BOTH validateSubharnesses and auditRepo MUST fail L7_NATIVE_AGENTS_PRESENT
    fs.rmSync(path.join(dir, '.claude/agents/product.md'));
    const missingAgentVal = validateSubharnesses(dir);
    assert.equal(missingAgentVal.valid, false);
    assert.equal(missingAgentVal.checks.L7_NATIVE_AGENTS_PRESENT.passed, false);
    assert.deepEqual(missingAgentVal.checks.L7_NATIVE_AGENTS_PRESENT.missingAgents, ['product']);

    const missingAgentAudit = auditRepo(dir);
    const nativeCheck = missingAgentAudit.checks.find((c) => c.id === 'L7_NATIVE_AGENTS_PRESENT');
    assert.equal(nativeCheck.passed, false);
    assert.equal(missingAgentAudit.maturityLevel, 6); // Dropped from L7 to L6!

    // Restore agent and introduce illegal write grant on product -> validator MUST fail
    scaffoldSubharnesses(dir, { departments: ['product'] });
    const prodCfgPath = path.join(dir, '.harness/subharnesses/product/config.json');
    const badCfg = JSON.parse(fs.readFileSync(prodCfgPath, 'utf8'));
    badCfg.permissions.allowedPaths.push('src/**');
    fs.writeFileSync(prodCfgPath, JSON.stringify(badCfg, null, 2));

    const broken = validateSubharnesses(dir);
    assert.equal(broken.valid, false);
    assert.ok(broken.errors.some((e) => /non-engineering/i.test(e)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2 CLI commands quickstart, init --tier starter, upgrade --tier team, and audit --summary work end-to-end', () => {
  const dir = makeTempRepo();
  const bin = path.join(ROOT, 'bin/harnesskit.mjs');
  try {
    const qsOut = execFileSync('node', [bin, 'quickstart', dir], { encoding: 'utf8' });
    assert.match(qsOut, /HarnessKit 60-Second Quickstart/);
    assert.match(qsOut, /Level 1 .* -> Level 4/);

    const summaryOut = execFileSync('node', [bin, 'audit', dir, '--summary'], { encoding: 'utf8' });
    assert.match(summaryOut, /Level 4/);
    assert.equal(summaryOut, formatAuditSummary(auditRepo(dir)));

    // Run verify-loop once to record live execution evidence before promoting to team (L6)
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });

    const upOut = execFileSync('node', [bin, 'upgrade', dir, '--tier', 'team'], { encoding: 'utf8' });
    const upJson = JSON.parse(upOut);
    assert.equal(upJson.tier, 'team');
    assert.equal(upJson.after.maturityLevel, 6);

    // init --tier starter alias works on fresh dir
    const dir2 = makeTempRepo();
    try {
      const initStarterOut = execFileSync('node', [bin, 'init', dir2, '--tier', 'starter', '--json'], { encoding: 'utf8' });
      const initJson = JSON.parse(initStarterOut);
      assert.equal(initJson.tier, 'starter');
      assert.equal(initJson.after.maturityLevel, 4);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.1 detectRepoStack recognizes polyglot monorepo verify_all.sh scripts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-poly-'));
  try {
    fs.mkdirSync(path.join(dir, 'products'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'products/verify_all.sh'), '#!/usr/bin/env bash\nexit 0\n');
    const report = auditRepo(dir);
    assert.ok(report.stack.languages.includes('polyglot'));
    assert.equal(report.stack.testCommand, 'bash products/verify_all.sh');
    assert.equal(report.maturityLevel, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2.2 ceo template, --preset c-suite, explicit humanGate, PROPOSAL_TEMPLATE.md, and <=1KB coordinator byte budget', () => {
  const dir = makeTempRepo();
  const bin = path.join(ROOT, 'bin/harnesskit.mjs');
  try {
    // Backwards-compatible default without --preset still yields 5 operational departments
    const dirDefault = makeTempRepo();
    try {
      const defRes = scaffoldSubharnesses(dirDefault);
      assert.deepEqual(defRes.departments, DEFAULT_DEPARTMENTS);
      assert.equal(defRes.preset, 'default');
      assert.equal(fs.existsSync(path.join(dirDefault, 'docs/executive/PROPOSAL_TEMPLATE.md')), false);
    } finally {
      fs.rmSync(dirDefault, { recursive: true, force: true });
    }

    // CLI --preset c-suite scaffolds all 6 C-Suite departments + PROPOSAL_TEMPLATE.md + humanGate
    const cliOut = execFileSync('node', [bin, 'subharness', 'init', dir, '--preset', 'c-suite'], {
      encoding: 'utf8',
    });
    const cliRes = JSON.parse(cliOut);
    assert.equal(cliRes.preset, 'c-suite');
    assert.deepEqual(cliRes.departments, CSUITE_DEPARTMENTS);
    assert.equal(cliRes.departments.length, 6);

    // Verify ceo config, humanGate, and Tier-1 hygiene
    const ceoCfg = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/subharnesses/ceo/config.json'), 'utf8')
    );
    assert.equal(ceoCfg.schemaVersion, '1.3.0');
    assert.equal(ceoCfg.permissions.readOnlyOnCode, true);
    assert.deepEqual(ceoCfg.permissions.allowedPaths, ['docs/executive/**', '.harness/subharnesses/ceo/**']);
    assert.ok(ceoCfg.permissions.deniedPaths.includes('src/**'));
    assert.ok(ceoCfg.permissions.deniedPaths.includes('.env*'));
    assert.ok(ceoCfg.permissions.disallowedTools.includes('Bash'));
    assert.deepEqual(ceoCfg.humanGate, HUMAN_GATE_DEFAULTS);

    // Verify index.json has top-level humanGate
    const indexJson = JSON.parse(
      fs.readFileSync(path.join(dir, '.harness/subharnesses/index.json'), 'utf8')
    );
    assert.equal(indexJson.preset, 'c-suite');
    assert.deepEqual(indexJson.humanGate, HUMAN_GATE_DEFAULTS);

    // Byte budgets: coordinator-contract.md <= 1,024 B even with all 6 C-Suite depts, ceo CONTEXT.md <= 2,048 B
    const contractText = fs.readFileSync(path.join(dir, '.harness/coordinator-contract.md'), 'utf8');
    const contractBytes = Buffer.byteLength(contractText, 'utf8');
    assert.ok(
      contractBytes <= COORDINATOR_MAX_BYTES,
      `6-dept coordinator-contract.md is ${contractBytes} bytes (> ${COORDINATOR_MAX_BYTES})`
    );
    assert.match(contractText, /`ceo`/);
    assert.match(contractText, /HANDOFF_WRITE_REQUEST/);
    assert.match(contractText, /humanGate/);

    const ceoCtxBytes = Buffer.byteLength(buildDepartmentContextMd(ceoCfg), 'utf8');
    assert.ok(
      ceoCtxBytes <= ICM_MAX_CONTEXT_BYTES,
      `ceo CONTEXT.md is ${ceoCtxBytes} bytes (> ${ICM_MAX_CONTEXT_BYTES})`
    );

    // PROPOSAL_TEMPLATE.md exists, has 6 sections + CDR, and zero Tier-2/Tier-3 leakage
    const proposalMd = fs.readFileSync(path.join(dir, 'docs/executive/PROPOSAL_TEMPLATE.md'), 'utf8');
    assert.match(proposalMd, /## 1\. Executive Verdict/);
    assert.match(proposalMd, /## 6\. Three Decision Options/);
    assert.match(proposalMd, /Change Decision Record \(CDR\)/);
    assert.doesNotMatch(proposalMd, /hypnotic|jason|jsearsy|P27-/i);
    assert.doesNotMatch(JSON.stringify(ceoCfg), /hypnotic|jason|jsearsy|P27-/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2.2 HANDOFF_WRITE_REQUEST fixes read-only persistence deadlock for compliance & finance and detects idle departments', () => {
  const dir = makeTempRepo();
  try {
    scaffoldSubharnesses(dir, { preset: 'c-suite' });

    // Read-only / no-Bash agents (compliance, finance, ceo) MUST use HANDOFF_WRITE_REQUEST and NOT Bash CLI write-back
    for (const dept of ['compliance', 'finance', 'ceo']) {
      const agentMd = fs.readFileSync(path.join(dir, `.claude/agents/${dept}.md`), 'utf8');
      assert.match(agentMd, /HANDOFF_WRITE_REQUEST/, `${dept}.md must document HANDOFF_WRITE_REQUEST`);
      assert.doesNotMatch(
        agentMd,
        /harnesskit\s+subharness\s+log/,
        `${dept}.md must NOT instruct Bash CLI write-back`
      );
      assert.match(agentMd, /Non-Delegable Human Gate/);
    }

    // Engineering (which allows Bash) keeps direct CLI write-back
    const engMd = fs.readFileSync(path.join(dir, '.claude/agents/engineering.md'), 'utf8');
    assert.match(engMd, /harnesskit subharness log --department engineering/);
    assert.match(engMd, /Non-Delegable Human Gate/);

    // Also verify pure buildNativeAgentMd directly for strict read-only compliance config
    const compCfg = buildDepartmentConfig('compliance', { testCommand: 'npm test' });
    const pureCompMd = buildNativeAgentMd(compCfg);
    assert.match(pureCompMd, /HANDOFF_WRITE_REQUEST/);
    assert.doesNotMatch(pureCompMd, /harnesskit subharness log/);

    // Log 1 real outcome for every C-Suite dept -> 100/100, L7_HUMAN_GATE_DEFINED & L7_READONLY_HANDOFF_SAFE pass
    for (const dept of CSUITE_DEPARTMENTS) {
      recordDepartmentOutcome(dir, {
        department: dept,
        task: `Completed ${dept} sprint`,
        outcome: 'pass',
        agentId: dept,
        delegatedBy: 'coordinator',
      });
    }
    const cleanVal = validateSubharnesses(dir);
    assert.equal(cleanVal.valid, true);
    assert.equal(cleanVal.score, 100);
    assert.equal(cleanVal.warnings.length, 0);
    assert.equal(cleanVal.checks.L7_HUMAN_GATE_DEFINED.passed, true);
    assert.equal(cleanVal.checks.L7_HUMAN_GATE_DEFINED.nonDelegableCount, HUMAN_GATE_DEFAULTS.nonDelegable.length);
    assert.equal(cleanVal.checks.L7_READONLY_HANDOFF_SAFE.passed, true);
    assert.deepEqual(cleanVal.checks.L7_READONLY_HANDOFF_SAFE.checkedDepartments, ['compliance']);
    assert.equal(cleanVal.checks.L7_IDLE_DEPARTMENT_WARNING.passed, true);

    // Add 2 more engineering outcomes (total 3) -> sibling depts with <= 1 trigger L7_IDLE_DEPARTMENT_WARNING
    recordDepartmentOutcome(dir, { department: 'engineering', task: 'Ship feature 2', outcome: 'pass' });
    recordDepartmentOutcome(dir, { department: 'engineering', task: 'Ship feature 3', outcome: 'pass' });
    const idleVal = validateSubharnesses(dir);
    assert.equal(idleVal.valid, true);
    assert.equal(idleVal.checks.L7_IDLE_DEPARTMENT_WARNING.passed, false);
    assert.equal(idleVal.checks.L7_IDLE_DEPARTMENT_WARNING.maxSiblingExecutedTasks, 3);
    assert.ok(idleVal.checks.L7_IDLE_DEPARTMENT_WARNING.idleDepartments.includes('ceo'));
    assert.ok(idleVal.checks.L7_IDLE_DEPARTMENT_WARNING.idleDepartments.includes('compliance'));

    // Regress compliance.md to broken Bash CLI write-back -> L7_READONLY_HANDOFF_SAFE must catch deadlock
    fs.writeFileSync(
      path.join(dir, '.claude/agents/compliance.md'),
      '---\nname: compliance\ntools: Read, Grep, Glob\ndisallowedTools: Edit, Write, Bash\n---\nRun harnesskit subharness log --department compliance\n'
    );
    const deadlockedVal = validateSubharnesses(dir);
    assert.equal(deadlockedVal.checks.L7_READONLY_HANDOFF_SAFE.passed, false);
    assert.deepEqual(deadlockedVal.checks.L7_READONLY_HANDOFF_SAFE.deadlockedDepartments, ['compliance']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.2.3 harnesskit snapshot matches HUD PWA schema, gitignores hud-snapshot.json, and NEVER reads private operator.local.json', () => {
  const dir = makeTempRepo();
  const bin = path.join(ROOT, 'bin/harnesskit.mjs');
  const PRIVATE_SENTINEL = 'ULTRA_SECRET_OPERATOR_NOTE_9981_DO_NOT_LEAK';
  try {
    upgradeRepo(dir, { tier: 'org' });
    logFailureAttribution(dir, {
      layer: 'harness',
      symptom: 'Unignored snapshot risk',
      fixArtifact: '.gitignore',
    });
    recordDepartmentOutcome(dir, {
      department: 'engineering',
      task: 'SHIP-123: Build HUD snapshot exporter',
      outcome: 'pass',
      metricDelta: '100% schema match',
      lesson: 'Keep Tier-3 operator.local.json unreadable by snapshot tools.',
      agentId: 'engineering',
      delegatedBy: 'coordinator',
    });

    // Place private Tier-3 operator.local.json containing secret sentinel
    fs.writeFileSync(
      path.join(dir, '.harness/operator.local.json'),
      JSON.stringify({
        schemaVersion: '1.0.0',
        interactionStyle: 'interactive',
        privateNote: PRIVATE_SENTINEL,
      })
    );

    // 1. Direct API export
    const res = exportHudSnapshot(dir);
    const outFile = path.join(dir, DEFAULT_SNAPSHOT_REL_PATH);
    assert.equal(res.written, true);
    assert.equal(res.outputPath, outFile);
    assert.equal(res.snapshotGitignored, true);
    assert.ok(fs.existsSync(outFile));

    const rawFile = fs.readFileSync(outFile, 'utf8');
    // Strict Tier-3 privacy check: sentinel MUST NEVER appear in snapshot output!
    assert.equal(rawFile.includes(PRIVATE_SENTINEL), false);
    assert.equal(JSON.stringify(res).includes(PRIVATE_SENTINEL), false);

    // Verify exact HUD PWA Import Snapshot schema fields (allowlist-only default in v1.3.0)
    const snap = JSON.parse(rawFile);
    assert.equal(snap.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
    assert.equal(snap.exportPolicy, 'allowlist-only');
    assert.equal(snap.sourceMode, 'snapshot');
    assert.equal(snap.maturityLevel, 7);
    assert.equal(snap.maturityScore, 100);
    assert.equal(snap.hasStopHook, true);
    assert.ok(snap.denyRuleCount >= 9);
    assert.ok(snap.nativeAgents.includes('engineering'));
    assert.ok(snap.nativeAgents.includes('product'));
    assert.equal(snap.tier3Presence.operatorLocalPresent, true);
    assert.equal(snap.tier3Presence.operatorLocalGitignored, true);
    assert.equal(snap.progress.present, true);
    assert.ok(snap.progress.bytes > 0);
    assert.ok(snap.graph && Array.isArray(snap.graph.nodes) && snap.graph.nodes.length >= 6);
    assert.equal(snap.subharnesses.length, 5);
    const eng = snap.subharnesses.find((s) => s.department === 'engineering');
    assert.ok(eng);
    assert.equal(eng.readOnlyOnCode, false);
    assert.equal(eng.hasNativeAgent, true);
    assert.ok(eng.contextBytes > 0 && eng.contextBytes <= ICM_MAX_CONTEXT_BYTES);
    assert.ok(eng.memory.some((m) => m.taskId === 'SHIP-123'));
    assert.equal(rawFile.includes('Keep Tier-3 operator.local.json unreadable by snapshot tools.'), false);
    assert.equal(snap.failures.length, 1);
    assert.equal(snap.failures[0].layer, 'harness');
    assert.equal('symptom' in snap.failures[0], false);
    assert.ok(Array.isArray(snap.traces) && snap.traces.length >= 1);
    assert.equal(snap.traces[0].title, 'SHIP-123');

    // Explicit opt-in includeLessons restores raw task/lesson prose
    const fullSnap = exportHudSnapshot(dir, { writeFile: false, includeLessons: true });
    assert.equal(fullSnap.exportPolicy, 'full-with-lessons');
    assert.equal(fullSnap.snapshot.traces[0].title, 'SHIP-123: Build HUD snapshot exporter');

    // 2. CLI default summary & --stdout mode
    const cliSummary = execFileSync('node', [bin, 'snapshot', dir], { encoding: 'utf8' });
    assert.match(cliSummary, /HarnessKit HUD Snapshot Exported/);
    assert.match(cliSummary, /\.harness\/hud-snapshot\.json/);
    assert.match(cliSummary, /Import Snapshot/);
    assert.equal(cliSummary.includes(PRIVATE_SENTINEL), false);

    const cliStdout = execFileSync('node', [bin, 'snapshot', dir, '--stdout', '--name', 'custom/private-repo'], {
      encoding: 'utf8',
    });
    const parsedStdout = JSON.parse(cliStdout);
    assert.equal(parsedStdout.repoName, 'custom/private-repo');
    assert.equal(cliStdout.includes(PRIVATE_SENTINEL), false);

    // 3. Claude Directory plugin/commands/quickstart.md includes 3-way Visual HUD guide with ZERO live-update violations
    const pluginQuickstart = fs.readFileSync(path.join(ROOT, 'plugin/commands/quickstart.md'), 'utf8');
    assert.match(pluginQuickstart, /Pick Local Folder/);
    assert.match(pluginQuickstart, /Import Snapshot/);
    assert.match(pluginQuickstart, /owner\/repo/);
    assert.doesNotMatch(pluginQuickstart, /https?:\/\//i);
    assert.doesNotMatch(pluginQuickstart, /\.(?:io|com|dev|org|net)\b/i);
    assert.doesNotMatch(pluginQuickstart, /\b(?:npm|npx|curl|install(?:s|ing|ed)?)\b/i);
    assert.doesNotMatch(pluginQuickstart, /\$[A-Za-z_0-9]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


