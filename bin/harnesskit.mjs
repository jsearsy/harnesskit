#!/usr/bin/env node
/**
 * HarnessKit v2.0.0 CLI — Developer Primitives for Deterministic Repo Harnesses,
 * Circuit-Broken Verification Loops, Zero-Copy Stop Hooks, and DAG Task Graphs.
 */

import {
  auditRepo,
  formatAuditMarkdown,
  formatAuditSummary,
  formatProveReport,
  proveRepo,
} from '../src/audit.mjs';
import {
  formatQuickstartSummary,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from '../src/scaffold.mjs';
import { validateGraphFile } from '../src/graph.mjs';
import { startStdioMcpServer } from '../src/mcp-server.mjs';
import { runVerifyHook } from '../src/verify-runner.mjs';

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
  console.log(`HarnessKit v2.0.0 (MIT OSS)
Your coding agent can't say it's done until your tests pass, and it won't burn tokens looping.
Published by Hypnotic Assembly LLC

Usage:
  harnesskit init [dir] [--minimal] [--tier starter|team] [--dry-run] [--force] [--json]
                                        Scaffold guardrails (--minimal = deny walls + verify loop only)
  harnesskit quickstart [dir] [--dry-run] [--force] [--json]
                                        Starter pack (deny walls, Stop hook, verify loop, progress ledger, .gitignore)
  harnesskit upgrade [dir] --tier <starter|team> [--dry-run] [--force] [--json]
                                        Promote starter -> team (DAG graph, init.sh, features.json, Builder/Reviewer agents)
  harnesskit audit [dir] [--strict-gates] [--summary] [--json]
                                        Audit Enforced vs. Configured Only vs. Missing guardrails, DAG gates & rule traps
  harnesskit prove [dir] [--json]
                                        Run local Config Rule-Matcher Proof, subfolder hook resolution & strict loop checks
  harnesskit graph [path] [--strict-gates] [--json]
                                        Validate .harness/graph.json acyclicity, parallel waves, gate reachability & Mermaid
  harnesskit verify-hook [dir] [--strict] [--claude-stop-adapter] [--task-id <id>] [--session-id <id>] [--reset-breaker]
                                        Zero-copy built-in verifier with session-scoped circuit-breaker (used by plugin hooks)
  harnesskit mcp [--allow-writes | --read-only]
                                        Start local zero-dependency stdio MCP server (3 read-only tools by default)
`);
}

try {
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'mcp') {
    startStdioMcpServer({
      allowWrites: hasFlag('--allow-writes') && !hasFlag('--read-only'),
    });
  } else if (cmd === 'verify-hook') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : flagValue('--dir') || null;
    const res = await runVerifyHook({
      repoDir: dir,
      strict: hasFlag('--strict'),
      claudeStopAdapter: hasFlag('--claude-stop-adapter'),
      taskId: flagValue('--task-id'),
      sessionId: flagValue('--session-id'),
      resetBreaker: hasFlag('--reset-breaker'),
    });
    process.exit(res.exitCode);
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
    const res = upgradeRepo(dir, {
      tier,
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
    const strictGates = hasFlag('--strict-gates');
    const report = auditRepo(dir, { strictGates });
    if (hasFlag('--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else if (hasFlag('--summary')) {
      process.stdout.write(formatAuditSummary(report));
    } else {
      process.stdout.write(formatAuditMarkdown(report));
    }
    if (strictGates && !report.strictGatesValid) {
      process.exit(1);
    }
  } else if (cmd === 'prove') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : flagValue('--dir') || process.cwd();
    const res = proveRepo(dir);
    if (hasFlag('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      process.stdout.write(formatProveReport(res));
    }
    if (!res.passed) process.exit(1);
  } else if (cmd === 'init') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : process.cwd();
    const tier = flagValue('--tier');
    const minimal = hasFlag('--minimal');
    const res = scaffoldRepo(dir, {
      tier,
      minimal,
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    if (tier === 'starter' && !minimal && !hasFlag('--json')) {
      console.log(formatQuickstartSummary(res));
    } else {
      console.log(JSON.stringify(res, null, 2));
    }
  } else if (cmd === 'graph') {
    const graphPath = args[1] && !args[1].startsWith('-') ? args[1] : '.harness/graph.json';
    const res = validateGraphFile(graphPath, { strictGates: hasFlag('--strict-gates') });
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
  } else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err?.message || err}`);
  process.exit(1);
}
