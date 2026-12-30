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

test('auditRepo flags non-deterministic CLAUDE.md rule traps and scaffoldRepo enforces core guardrails + valid DAG', () => {
  const dir = makeTempRepo();
  try {
    const before = auditRepo(dir);
    assert.equal(before.enforced.length, 0);
    assert.equal(before.ruleTraps.length, 3);
    assert.equal(before.passed, false);

    const mdBefore = formatAuditMarkdown(before);
    assert.match(mdBefore, /Non-Deterministic Rule Traps/);
    assert.doesNotMatch(mdBefore, /tokenguard/i);

    const scaffoldRes = scaffoldRepo(dir);
    assert.equal(scaffoldRes.written.length, 7);
    assert.ok(scaffoldRes.written.includes('.gitignore'));

    // Honest scoring: static setup files alone cap at Level <= 4 and score <= 55, while core guardrails are Enforced
    const afterStatic = auditRepo(dir);
    assert.equal(afterStatic.passed, true);
    assert.equal(afterStatic.enforced.length, 4);
    assert.equal(afterStatic.ruleTraps.length, 0);
    assert.ok(afterStatic.maturityLevel <= 4);
    assert.ok(afterStatic.score <= 55);

    // Generated graph must be 100% valid with parallel Wave 2
    const graphRes = validateGraphFile(path.join(dir, '.harness/graph.json'));
    assert.equal(graphRes.valid, true);
    assert.equal(graphRes.errors.length, 0);
    assert.equal(graphRes.warnings.length, 0);
    assert.deepEqual(graphRes.waves[1], ['implement', 'write_tests']);
    assert.match(graphRes.mermaid, /^flowchart LR/);

    // Generated verify-loop.mjs must execute and exit 0 against passing test script
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });

    const afterVerified = auditRepo(dir);
    assert.equal(afterVerified.passed, true);
    assert.equal(afterVerified.maturityLevel, 6);
    assert.equal(afterVerified.score, 90);
    assert.equal(afterVerified.ruleTraps.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('quickstart scaffolds ONLY Day-1 Starter Pack with zero clutter and plain-English summary', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');

    const res = quickstartRepo(dir);
    assert.equal(res.tier, 'starter');
    assert.equal(res.before.enforcedCount, 0);
    assert.equal(res.after.enforcedCount, 3);
    assert.equal(res.after.ruleTrapCount, 0);

    // Running verify-loop.mjs proves live execution
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });
    const afterRun = auditRepo(dir);
    assert.equal(afterRun.passed, true);
    assert.equal(afterRun.maturityLevel, 4);
    assert.equal(afterRun.score, 70);

    // Exact Day-1 starter artifacts exist
    assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/verify-loop.mjs')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/progress.md')));
    assert.ok(fs.existsSync(path.join(dir, '.harness/operator.local.json.example')));

    // No team/graph clutter dumped on Day 1
    assert.equal(fs.existsSync(path.join(dir, '.harness/graph.json')), false);
    assert.equal(fs.existsSync(path.join(dir, '.harness/features.json')), false);

    // .gitignore updated non-destructively with .harness/operator.local.json
    const gi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.match(gi, /node_modules\//);
    assert.match(gi, /\.harness\/operator\.local\.json/);

    // Example personal config is strictly Tier-1 universal (no hardcoded founder names)
    const exampleCfg = JSON.parse(fs.readFileSync(path.join(dir, '.harness/operator.local.json.example'), 'utf8'));
    assert.equal(exampleCfg.interactionStyle, 'interactive');
    assert.equal(exampleCfg.confirmBeforeDestructive, true);
    assert.doesNotMatch(JSON.stringify(exampleCfg), /hypnotic|jason|jsearsy/i);

    const summary = formatQuickstartSummary(res);
    assert.match(summary, /Enforced 0 -> 3/);
    assert.match(summary, /harnesskit prove/);
    assert.match(summary, /harnesskit upgrade --tier team/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('progressive upgrade promotes starter -> team without clobbering customized files and rejects removed org tier', () => {
  const dir = makeTempRepo();
  try {
    quickstartRepo(dir);
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });

    const customProgress = '# Custom Team Progress\n- Keep my custom notes!\n';
    fs.writeFileSync(path.join(dir, '.harness/progress.md'), customProgress);

    const teamRes = upgradeRepo(dir, { tier: 'team' });
    assert.equal(teamRes.tier, 'team');
    assert.equal(teamRes.after.enforcedCount, 4);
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

    // Removed org tier throws cleanly
    assert.throws(() => upgradeRepo(dir, { tier: 'org' }), /Invalid tier/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2_NO_PERSONAL_LEAK flags un-gitignored .harness/operator.local.json and passes once gitignored', () => {
  const dir = makeTempRepo();
  try {
    quickstartRepo(dir);
    fs.rmSync(path.join(dir, '.gitignore'));
    fs.writeFileSync(
      path.join(dir, '.harness/operator.local.json'),
      JSON.stringify({ schemaVersion: '1.0.0', interactionStyle: 'concise', confirmBeforeDestructive: true })
    );

    const leaked = auditRepo(dir);
    const leakCheck = leaked.checks.find((c) => c.id === 'L2_NO_PERSONAL_LEAK');
    assert.equal(leakCheck.passed, false);
    assert.equal(leaked.passed, false);
    assert.ok(leaked.missing.includes('personal_config_hygiene'));
    assert.ok(leaked.warnings.some((w) => /L2_NO_PERSONAL_LEAK/.test(w)));

    fs.writeFileSync(path.join(dir, '.gitignore'), '.harness/operator.local.json\n');
    const fixed = auditRepo(dir);
    const fixedCheck = fixed.checks.find((c) => c.id === 'L2_NO_PERSONAL_LEAK');
    assert.equal(fixedCheck.passed, true);
    assert.equal(fixed.passed, true);
    assert.ok(fixed.enforced.includes('personal_config_hygiene'));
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

test('Claude plugin manifests, hooks/hooks.json, and bundled skill adhere to v2.0.1 schema while plugin/ stays untouched', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  const market = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const dirPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/.claude-plugin/plugin.json'), 'utf8'));
  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks/hooks.json'), 'utf8'));
  const skill = fs
    .readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8')
    .replace(/\r\n/g, '\n');

  assert.equal(plugin.name, 'harnesskit');
  assert.equal(plugin.displayName, 'HarnessKit — Repo Agent Harnesses, Loops & Task Graphs');
  assert.equal(plugin.version, '2.0.1');
  assert.equal(market.plugins[0].name, 'harnesskit');
  assert.equal(market.plugins[0].version, '2.0.1');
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
  assert.match(hooks.hooks.Stop[0].hooks[0].command, /CLAUDE_PLUGIN_ROOT.*verify-hook --claude-stop-adapter/);
  assert.match(skill, /^---\nname:\s*harness-loop-graph-architect\ndescription:/);
});

test('stdio MCP server v2.0.1 with --allow-writes exposes 7 tools including harness_prove_guards, harness_quickstart_repo, and harness_upgrade_tier', async () => {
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
        params: { name: 'harness_prove_guards', arguments: { repoDir: dir } },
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
    assert.equal(responses[0].result.serverInfo.version, '2.0.1');
    assert.equal(responses[0].result.serverInfo.mode, 'read-write');
    assert.equal(responses[1].result.tools.length, 7);
    const toolNames = responses[1].result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('harness_audit_repo'));
    assert.ok(toolNames.includes('harness_validate_graph'));
    assert.ok(toolNames.includes('harness_prove_guards'));
    assert.ok(toolNames.includes('harness_quickstart_repo'));
    assert.ok(toolNames.includes('harness_upgrade_tier'));
    assert.ok(toolNames.includes('harness_scaffold_repo'));
    assert.ok(toolNames.includes('harness_check_convergence'));

    const qsPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(qsPayload.tier, 'starter');
    assert.equal(qsPayload.after.enforcedCount, 3);

    const upPayload = JSON.parse(responses[3].result.content[0].text);
    assert.equal(upPayload.tier, 'team');
    assert.equal(upPayload.after.enforcedCount, 4);

    const provePayload = JSON.parse(responses[4].result.content[0].text);
    assert.equal(provePayload.passed, true);
    assert.equal(provePayload.passedCount, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI commands quickstart, init --tier starter, upgrade --tier team, and audit --summary work end-to-end', () => {
  const dir = makeTempRepo();
  const bin = path.join(ROOT, 'bin/harnesskit.mjs');
  try {
    const qsOut = execFileSync('node', [bin, 'quickstart', dir], { encoding: 'utf8' });
    assert.match(qsOut, /HarnessKit 60-Second Quickstart/);
    assert.match(qsOut, /Enforced 0 -> 3/);

    const summaryOut = execFileSync('node', [bin, 'audit', dir, '--summary'], { encoding: 'utf8' });
    assert.match(summaryOut, /Enforced: 3 \| Configured Only: 1 \| Missing: 1/);
    assert.doesNotMatch(summaryOut, /\/100/);
    assert.equal(summaryOut, formatAuditSummary(auditRepo(dir)));

    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });

    const upOut = execFileSync('node', [bin, 'upgrade', dir, '--tier', 'team'], { encoding: 'utf8' });
    const upJson = JSON.parse(upOut);
    assert.equal(upJson.tier, 'team');
    assert.equal(upJson.after.enforcedCount, 4);

    const dir2 = makeTempRepo();
    try {
      const initStarterOut = execFileSync('node', [bin, 'init', dir2, '--tier', 'starter', '--json'], { encoding: 'utf8' });
      const initJson = JSON.parse(initStarterOut);
      assert.equal(initJson.tier, 'starter');
      assert.equal(initJson.after.enforcedCount, 3);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('detectRepoStack recognizes polyglot monorepo verify_all.sh scripts', () => {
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
