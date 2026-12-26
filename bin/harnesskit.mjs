#!/usr/bin/env node
/**
 * HarnessKit v1.1 CLI — Audit, scaffold & run Anthropic-style Agent Harnesses,
 * Exit-Code-2 Verification Loops, DAG Execution Graphs, and Multi-Department Sub-Harnesses.
 */

import { auditRepo, formatAuditMarkdown } from '../src/audit.mjs';
import { scaffoldRepo } from '../src/scaffold.mjs';
import { validateGraphFile } from '../src/graph.mjs';
import { logFailureAttribution } from '../src/convergence.mjs';
import {
  DEFAULT_DEPARTMENTS,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from '../src/subharness.mjs';
import { startStdioMcpServer } from '../src/mcp-server.mjs';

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
  console.log(`HarnessKit v1.1.0 — Repo Agent Harness, Loop, DAG Graph & Sub-Harness Toolkit
Published by Hypnotic Assembly LLC

Usage:
  harnesskit audit [dir] [--json]               Score repo maturity (Level 0-7) & detect CLAUDE.md rule traps
  harnesskit init [dir] [--dry-run] [--force]   Scaffold Level 7 hooks, Stop-hook loop, DAG graph & handoff files
  harnesskit graph [path] [--json]              Validate .harness/graph.json, show parallel waves & Mermaid diagram
  harnesskit subharness init [dir] [--departments=engineering,marketing,finance,compliance] [--dry-run] [--force]
                                                Scaffold isolated department sub-harnesses + <2KB ICM routers + memory logs
  harnesskit subharness validate [dir] [--json] Audit sub-harness permission boundaries, ICM ceilings & memory logs
  harnesskit subharness log [dir] --department <d> --task <t> --outcome <pass|fail|blocked> [--lesson <l>] [--metric <m>]
                                                Write a task outcome back to department memory for continuous learning
  harnesskit log-failure --layer <l> --symptom <s> [--root-cause <r>] [--fix <f>] [--dir <d>]
                                                Record a Level 7 failure attribution entry (prompt|context|harness|loop|graph)
  harnesskit mcp                                Start the local zero-dependency stdio MCP server (8 tools)
`);
}

try {
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'mcp') {
    startStdioMcpServer();
  } else if (cmd === 'audit') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const report = auditRepo(dir);
    if (hasFlag('--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatAuditMarkdown(report));
    }
  } else if (cmd === 'init') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const res = scaffoldRepo(dir, {
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    console.log(JSON.stringify(res, null, 2));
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
      const departments = deptFlag
        ? deptFlag.split(',').map((s) => s.trim()).filter(Boolean)
        : DEFAULT_DEPARTMENTS;
      const res = scaffoldSubharnesses(dir, {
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
