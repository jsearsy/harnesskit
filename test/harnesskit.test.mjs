import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { auditRepo, formatAuditMarkdown } from '../src/audit.mjs';
import { scaffoldRepo } from '../src/scaffold.mjs';
import { validateGraph, validateGraphFile } from '../src/graph.mjs';
import { logFailureAttribution, recordLoopIteration } from '../src/convergence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-test-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo-app', scripts: { test: 'node -e "process.exit(0)"', lint: 'echo ok' } }, null, 2)
  );
  fs.writeFileSync(
    path.join(dir, 'CLAUDE.md'),
    '# Guidelines\nNever read .env files.\nAlways run tests before finishing.\nNever force push to main.\n'
  );
  return dir;
}

test('auditRepo flags non-deterministic CLAUDE.md rule traps and scaffoldRepo upgrades repo to Level 7 (100/100)', () => {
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
    assert.equal(scaffoldRes.written.length, 7);

    const after = auditRepo(dir);
    assert.equal(after.maturityLevel, 7);
    assert.equal(after.score, 100);
    assert.equal(after.ruleTraps.length, 0);

    // Generated graph must be 100% valid with parallel Wave 2
    const graphRes = validateGraphFile(path.join(dir, '.harness/graph.json'));
    assert.equal(graphRes.valid, true);
    assert.equal(graphRes.errors.length, 0);
    assert.equal(graphRes.warnings.length, 0);
    assert.deepEqual(graphRes.waves[1], ['implement', 'write_tests']);
    assert.match(graphRes.mermaid, /^flowchart LR/);

    // Generated verify-loop.mjs must execute and exit 0 against passing test script
    execFileSync('node', ['.harness/verify-loop.mjs'], { cwd: dir, stdio: 'pipe' });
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

test('Claude plugin manifests and bundled skill adhere to 2026 schema', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
  const market = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const mcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  const skill = fs.readFileSync(path.join(ROOT, 'skills/harness-loop-graph-architect/SKILL.md'), 'utf8');

  assert.equal(plugin.name, 'harnesskit');
  assert.equal(market.plugins[0].name, 'harnesskit');
  assert.equal(mcp.mcpServers.harnesskit.command, 'node');
  assert.match(skill, /^---\nname:\s*harness-loop-graph-architect\ndescription:/);
});

test('stdio MCP server handles initialize, tools/list, and tools/call end-to-end', async () => {
  const dir = makeTempRepo();
  try {
    const child = spawn('node', [path.join(ROOT, 'bin/harnesskit.mjs'), 'mcp'], {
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
        params: { name: 'harness_audit_repo', arguments: { repoDir: dir, format: 'json' } },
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

    assert.equal(responses.length, 3);
    assert.equal(responses[0].result.serverInfo.name, 'harnesskit');
    assert.equal(responses[0].result.serverInfo.version, '1.1.0');
    assert.equal(responses[1].result.tools.length, 8);
    const auditPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(auditPayload.maturityLevel, 1);
    assert.equal(auditPayload.ruleTraps.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.1 subharnesses scaffold, validate permission isolation & ICM budgets, and record memory outcomes', async () => {
  const {
    scaffoldSubharnesses,
    validateSubharnesses,
    recordDepartmentOutcome,
  } = await import('../src/subharness.mjs');

  const dir = makeTempRepo();
  try {
    const res = scaffoldSubharnesses(dir);
    assert.deepEqual(res.departments, ['engineering', 'marketing', 'finance', 'compliance']);
    assert.equal(res.written.length, 13); // 4 depts x 3 files + index.json

    const valid = validateSubharnesses(dir);
    assert.equal(valid.valid, true);
    assert.equal(valid.score, 100);
    assert.equal(valid.departmentCount, 4);
    assert.equal(valid.errors.length, 0);

    // Record outcomes and confirm rolling pass rate & recent lessons
    const log1 = recordDepartmentOutcome(dir, {
      department: 'marketing',
      task: 'Launch Wave 1',
      outcome: 'pass',
      metricDelta: '+18 trials',
      lesson: 'Comparison pages outperformed generic launch posts',
    });
    assert.equal(log1.totalOutcomes, 2); // init + log1
    assert.equal(log1.passRatePct, 100);

    const log2 = recordDepartmentOutcome(dir, {
      department: 'marketing',
      task: 'Cold ad test',
      outcome: 'fail',
      lesson: 'Broad match ads wasted clicks; stick to exact match',
    });
    assert.equal(log2.totalOutcomes, 3);
    assert.equal(log2.passRatePct, 67);
    assert.ok(log2.recentLessons.some((l) => /exact match/i.test(l)));

    // Introduce an illegal write grant on marketing -> validator MUST fail
    const mktCfgPath = path.join(dir, '.harness/subharnesses/marketing/config.json');
    const badCfg = JSON.parse(fs.readFileSync(mktCfgPath, 'utf8'));
    badCfg.permissions.allowedPaths.push('src/**');
    fs.writeFileSync(mktCfgPath, JSON.stringify(badCfg, null, 2));

    const broken = validateSubharnesses(dir);
    assert.equal(broken.valid, false);
    assert.ok(broken.errors.some((e) => /non-engineering/i.test(e)));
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

