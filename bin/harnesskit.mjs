#!/usr/bin/env node
/**
 * HarnessKit v1.2 CLI — Progressive Cold-Start, Audit, Scaffold & Enforce
 * Anthropic-style Agent Harnesses, Exit-Code-2 Verification Loops,
 * DAG Execution Graphs, and Enforced Multi-Department Sub-Harnesses.
 */

import { auditRepo, formatAuditMarkdown, formatAuditSummary } from '../src/audit.mjs';
import {
  formatQuickstartSummary,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from '../src/scaffold.mjs';
import { validateGraphFile } from '../src/graph.mjs';
import { logFailureAttribution } from '../src/convergence.mjs';
import {
  DEFAULT_DEPARTMENTS,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from '../src/subharness.mjs';
import { startStdioMcpServer } from '../src/mcp-server.mjs';
import { exportHudSnapshot, formatSnapshotSummary } from '../src/snapshot.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';

function flagValue(name) {
  const eqPrefix = `${name}=`;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(eqPrefix)) return args[i].slice(eqPrefix.length);
  }
  return null;
}

function hasFlag(name) {
  return args.includes(name);
}

function printHelp() {
  console.log(`HarnessKit v1.2.3 — Repo Agent Harness, Loop, DAG Graph & Sub-Harness Toolkit
Published by Hypnotic Assembly LLC

Usage:
  harnesskit quickstart [dir] [--dry-run] [--force] [--json]
                                                Day-1 60-second L4 Starter Pack (deny walls, Stop hook, verify loop, progress ledger)
  harnesskit upgrade [dir] --tier <starter|team|org> [--preset default|c-suite] [--departments=...] [--dry-run] [--force] [--json]
                                                Promote L4 Starter -> L6 Team (DAG + Builder/Reviewer) -> L7 Org (Sub-Harnesses)
  harnesskit audit [dir] [--summary] [--json]   Score repo maturity (Level 0-7), detect rule traps & delegation gaps
  harnesskit init [dir] [--tier <starter|team|org>] [--dry-run] [--force] [--json]
                                                Scaffold HarnessKit files (use --tier starter for 60s Day-1 quickstart)
  harnesskit snapshot [dir] [--out <path>] [--name <repoName>] [--stdout] [--json]
                                                Export a zero-egress .harness/hud-snapshot.json for HarnessKit HUD PWA (never reads operator.local.json)
  harnesskit graph [path] [--json]              Validate .harness/graph.json, show parallel waves & Mermaid diagram
  harnesskit subharness init [dir] [--preset default|c-suite] [--departments=...] [--dry-run] [--force]
                                                Scaffold isolated department sub-harnesses + native .claude/agents/<dept>.md + humanGate + coordinator contract
  harnesskit subharness validate [dir] [--json] Audit sub-harness isolation, native agents, humanGate, read-only handoff & delegation evidence
  harnesskit subharness log [dir] --department <d> --task <t> --outcome <pass|fail|blocked> [--lesson <l>] [--metric <m>] [--agent-id <id>] [--delegated-by <who>]
                                                Write a task outcome back to department memory for continuous learning
  harnesskit log-failure --layer <l> --symptom <s> [--root-cause <r>] [--fix <f>] [--dir <d>]
                                                Record a Level 7 failure attribution entry (prompt|context|harness|loop|graph)
  harnesskit mcp                                Start the local zero-dependency stdio MCP server (11 tools)
`);
}

try {
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'mcp') {
    startStdioMcpServer();
  } else if (cmd === 'quickstart') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const res = quickstartRepo(dir, {
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    if (hasFlag('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      process.stdout.write(formatQuickstartSummary(res));
    }
  } else if (cmd === 'upgrade') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const tier = flagValue('--tier') || 'team';
    const deptFlag = flagValue('--departments');
    const preset = flagValue('--preset') || undefined;
    const departments = deptFlag
      ? deptFlag.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const res = upgradeRepo(dir, {
      tier,
      departments,
      preset,
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    if (hasFlag('--json') || tier !== 'starter') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      process.stdout.write(formatQuickstartSummary(res));
    }
  } else if (cmd === 'audit') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const report = auditRepo(dir);
    if (hasFlag('--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else if (hasFlag('--summary')) {
      process.stdout.write(formatAuditSummary(report));
    } else {
      process.stdout.write(formatAuditMarkdown(report));
    }
  } else if (cmd === 'init') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const tier = flagValue('--tier');
    const res = scaffoldRepo(dir, {
      tier,
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    if (tier === 'starter' && !hasFlag('--json')) {
      console.log(formatQuickstartSummary(res));
    } else {
      console.log(JSON.stringify(res, null, 2));
    }
  } else if (cmd === 'snapshot') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : flagValue('--dir') || process.cwd();
    const stdoutOnly = hasFlag('--stdout');
    const res = exportHudSnapshot(dir, {
      outputPath: flagValue('--out') || null,
      repoName: flagValue('--name') || null,
      writeFile: !stdoutOnly,
    });
    if (stdoutOnly) {
      console.log(JSON.stringify(res.snapshot, null, 2));
    } else if (hasFlag('--json')) {
      const { snapshot: _omit, ...meta } = res;
      console.log(JSON.stringify(meta, null, 2));
    } else {
      process.stdout.write(formatSnapshotSummary(res));
    }
  } else if (cmd === 'graph') {
    const graphPath = args[1] && !args[1].startsWith('-') ? args[1] : '.harness/graph.json';
    const res = validateGraphFile(graphPath);
    if (hasFlag('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Graph Valid: ${res.valid ? 'YES' : 'NO'} (${res.nodeCount} nodes, ${res.waveCount} parallel waves)`);
      res.waves.forEach((w, idx) => console.log(`  Wave ${idx + 1}: ${w.join(', ')}`));
      if (res.errors.length) {
        console.log('\nErrors:');
        res.errors.forEach((e) => console.log(`  - ${e}`));
      }
      if (res.warnings.length) {
        console.log('\nWarnings:');
        res.warnings.forEach((w) => console.log(`  - ${w}`));
      }
      console.log('\n```mermaid\n' + res.mermaid + '\n```');
    }
    if (!res.valid) process.exit(1);
  } else if (cmd === 'subharness') {
    const sub = args[1] || 'validate';
    const dir = args[2] && !args[2].startsWith('-') ? args[2] : flagValue('--dir') || process.cwd();
    if (sub === 'init') {
      const deptFlag = flagValue('--departments');
      const preset = flagValue('--preset') || undefined;
      const departments = deptFlag
        ? deptFlag.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      const res = scaffoldSubharnesses(dir, {
        preset,
        departments,
        dryRun: hasFlag('--dry-run'),
        force: hasFlag('--force'),
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (sub === 'validate') {
      const res = validateSubharnesses(dir);
      console.log(JSON.stringify(res, null, 2));
      if (!res.valid) process.exit(1);
    } else if (sub === 'log') {
      const res = recordDepartmentOutcome(dir, {
        department: flagValue('--department'),
        task: flagValue('--task'),
        outcome: flagValue('--outcome'),
        metricDelta: flagValue('--metric') || '',
        lesson: flagValue('--lesson') || '',
        nextRule: flagValue('--next-rule') || '',
        agentId: flagValue('--agent-id') || '',
        delegatedBy: flagValue('--delegated-by') || '',
      });
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.error(`Unknown subharness action: ${sub}`);
      printHelp();
      process.exit(1);
    }
  } else if (cmd === 'log-failure') {
    const res = logFailureAttribution(flagValue('--dir') || process.cwd(), {
      layer: flagValue('--layer'),
      symptom: flagValue('--symptom'),
      rootCause: flagValue('--root-cause') || '',
      fixArtifact: flagValue('--fix') || '',
      taskId: flagValue('--task') || '',
    });
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err?.message || err}`);
  process.exit(1);
}
