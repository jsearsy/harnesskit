#!/usr/bin/env node
/**
 * HarnessKit v1.2 CLI — Progressive Cold-Start, Audit, Scaffold & Enforce
 * Anthropic-style Agent Harnesses, Exit-Code-2 Verification Loops,
 * DAG Execution Graphs, and Enforced Multi-Department Sub-Harnesses.
 */

import fs from 'node:fs';
import path from 'node:path';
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
import { logFailureAttribution } from '../src/convergence.mjs';
import {
  DEFAULT_DEPARTMENTS,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from '../src/subharness.mjs';
import { startStdioMcpServer } from '../src/mcp-server.mjs';
import { exportHudSnapshot, formatSnapshotSummary } from '../src/snapshot.mjs';
import {
  formatTimelineList,
  formatTimelineVerify,
  initTimeline,
  listTimelineEvents,
  logTimelineEvent,
  verifyTimeline,
} from '../src/timeline.mjs';
import { applyHandoffRequests } from '../src/handoff.mjs';
import { formatCouncilLintSummary, lintCouncilDirectory } from '../src/council-lint.mjs';
import {
  auditIdeationRun,
  formatIdeateAudit,
  formatIdeateSeal,
  initIdeationRun,
  logIdeationPass,
  sealIdeationRun,
} from '../src/ideate.mjs';
import {
  appendFailureRecord,
  auditFailureLog,
  formatFailureAudit,
  promoteFailureRecord,
} from '../src/failure-loop.mjs';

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

function flagValues(name) {
  const eqPrefix = `${name}=`;
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) {
      out.push(args[i + 1]);
      i += 1;
    } else if (args[i].startsWith(eqPrefix)) {
      out.push(args[i].slice(eqPrefix.length));
    }
  }
  return out;
}

function hasFlag(name) {
  return args.includes(name);
}

function printHelp() {
  console.log(`HarnessKit Core v1.3.1 (MIT OSS — $0 Forever)
Deterministic Repo Harness, Strict CI Verifier, DAG Graph & Opt-In Org Kernel
Published by Hypnotic Assembly LLC

Usage:
  harnesskit quickstart [dir] [--dry-run] [--force] [--json]
                                                Day-1 60-second L4 safety net (deny walls, Stop hook adapter, strict verify loop, progress ledger)
  harnesskit upgrade [dir] --tier <starter|team|org> [--preset default|c-suite|flywheel-org] [--departments=...] [--dry-run] [--force] [--json]
                                                Promote L4 -> L6 Team (DAG + Builder/Reviewer) -> L7 Org (Sub-Harnesses)
  harnesskit audit [dir] [--strict-gates] [--summary] [--json]
                                                Audit repo maturity (Configured vs. Verified), validate DAG acyclicity/gates & scan nested ICM traps
  harnesskit prove [dir] [--json]
                                                Actively prove installed guards (deny rules, $CLAUDE_PROJECT_DIR Stop hook, strict fail-closed verify loop) without mutating source files
  harnesskit init [dir] [--minimal] [--tier <starter|team|org>] [--preset flywheel-org] [--dry-run] [--force] [--json]
                                                Scaffold lean core files (--minimal = deny walls + verify hook only; --preset flywheel-org = full multi-dept org)
  harnesskit snapshot [dir] [--out <path>] [--name <repoName>] [--include-lessons] [--stdout] [--json]
                                                Export allowlist-only .harness/hud-snapshot.json (omits raw lesson/issue prose unless --include-lessons)
  harnesskit graph [path] [--strict-gates] [--json]
                                                Validate .harness/graph.json acyclicity, waves, evaluator/gate reachability & Mermaid diagram
  harnesskit subharness init [dir] [--preset default|c-suite|flywheel-org] [--departments=...] [--dry-run] [--force]
                                                Scaffold isolated department sub-harnesses + native .claude/agents/<dept>.md + humanGate + coordinator contract
  harnesskit subharness validate [dir] [--json] Audit sub-harness isolation, native agents, humanGate, read-only handoff & delivered-only delegation evidence
  harnesskit subharness log [dir] --department <d> --task <t> --outcome <pass|fail|blocked|warn> [--lesson <l>] [--metric <m>] [--agent-id <id>] [--delegated-by <who>] [--verified-by <who>]
                                                Write a task outcome back to department memory for continuous learning
  harnesskit log-failure --layer <l> --symptom <s> [--root-cause <r>] [--fix <f>] [--dir <d>]
                                                Record a Level 7 failure attribution entry (prompt|context|harness|loop|graph)
  harnesskit failures audit [dir] [--strict] [--json]
                                                Audit .harness/failure-log.jsonl promotion loop, missing fixes & Secret Firewall
  harnesskit failures log [dir] --issue <text> [--category <c>] [--layer <l>] [--fix <text>] [--status <open|promoted|wontfix>] [--rule-id <id>] [--id <id>] [--ts <iso>]
                                                Append a secret-firewalled failure record to .harness/failure-log.jsonl
  harnesskit failures promote [dir] --id <id> --rule-id <ruleId> [--fix <text>]
                                                Promote an open failure record to status="promoted" with deterministic rule ID
  harnesskit timeline init [dir] [--json]       Ensure .harness/decision-timeline.jsonl exists (never overwrites existing entries)
  harnesskit timeline log [dir] --type <t> --from <n> --to <n1,n2> --title <t> --summary <s> [--parent <id>] [--thread <id>] [--thread-title <t>] [--artifact <p>] [--vault-tier <t>] [--metrics <json>] [--ts <iso>]
                                                Append a causally linked event with strict Tier-3 & Secret Firewall enforcement
  harnesskit timeline list [dir] [--type <t>] [--thread <id>] [--json]
                                                Render chronological decision timeline or filtered causal thread
  harnesskit timeline verify [dir] [--json]     Verify JSONL schema, monotonic timestamps, causal parentId links & 0 secret violations
  harnesskit handoff apply [dir] (--file <path> | --json '<json>' | -) [--dry-run]
                                                Validate & append structured HANDOFF_WRITE_REQUEST JSON to .harness/subharnesses/<dept>/memory.jsonl (with Secret Firewall)
  harnesskit council-lint [dir] [--public] [--strict] [--blocklist <path>] [--json]
                                                Lint *.md council memos for forbidden overclaims, stale statutes/rails, and --public leaks
  harnesskit ideate init [dir] --slug <s> --theme <t> [--constraints <c1,c2>] [--anti-portfolio <path>] [--lenses <l1,...>] [--force] [--json]
                                                Initialize a HA-IDEATION-v1 7-Pass Recursive Cognitive Funnel run under .harness/ideation/<slug>/
  harnesskit ideate log [dir] --slug <s> --pass <0..7> --author-type <human|agent> --actor <a> --summary <text> [--lens <l>] [--sources <u1,u2>] [--candidates-in <n>] [--candidates-out <n>] [--killed <n>] [--kill-reasons <r1;r2>] [--human-rationale <text>] [--ts <iso>]
                                                Append a SHA-256 hash-chained provenance pass with strict Tier-3 & Secret Firewall enforcement
  harnesskit ideate audit [dir] --slug <s> [--strict] [--json]
                                                Audit hash-chain integrity, secret firewall, all 7 passes & Pass 7 human authorship (0-100 score)
  harnesskit ideate seal [dir] --slug <s> [--strict] [--key-env <ENV_VAR>] [--log-timeline] [--json]
                                                Emit provenance-certificate.json (SHA-256 digest + optional Ed25519 signature via env var)
  harnesskit mcp [--allow-writes | --read-only] Start the local zero-dependency stdio MCP server (read-only by default; --allow-writes enables file-writing tools)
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
    const preset = flagValue('--preset');
    const minimal = hasFlag('--minimal');
    const res = scaffoldRepo(dir, {
      tier,
      preset,
      minimal,
      dryRun: hasFlag('--dry-run'),
      force: hasFlag('--force'),
    });
    if (tier === 'starter' && !minimal && !preset && !hasFlag('--json')) {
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
      includeLessons: hasFlag('--include-lessons'),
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
        verifiedBy: flagValue('--verified-by') || '',
        independentlyVerified: hasFlag('--independently-verified'),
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
  } else if (cmd === 'failures') {
    const sub = args[1] || 'audit';
    const dir = args[2] && !args[2].startsWith('-') ? args[2] : flagValue('--dir') || process.cwd();
    if (sub === 'audit') {
      const res = auditFailureLog(dir, { strict: hasFlag('--strict') });
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        process.stdout.write(formatFailureAudit(res));
      }
      if (!res.ok) process.exit(1);
    } else if (sub === 'log') {
      const res = appendFailureRecord(dir, {
        id: flagValue('--id') || undefined,
        ts: flagValue('--ts') || undefined,
        category: flagValue('--category') || undefined,
        layer: flagValue('--layer') || 'harness',
        issue: flagValue('--issue') || flagValue('--symptom'),
        fix: flagValue('--fix') || '',
        status: flagValue('--status') || undefined,
        promotedRuleId: flagValue('--rule-id') || flagValue('--promoted-rule-id') || null,
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (sub === 'promote') {
      const res = promoteFailureRecord(
        dir,
        flagValue('--id'),
        flagValue('--rule-id') || flagValue('--promoted-rule-id'),
        { fix: flagValue('--fix') }
      );
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.error(`Unknown failures action: ${sub}`);
      printHelp();
      process.exit(1);
    }
  } else if (cmd === 'timeline') {
    const sub = args[1] || 'list';
    const dir = args[2] && !args[2].startsWith('-') ? args[2] : flagValue('--dir') || process.cwd();
    if (sub === 'init') {
      const res = initTimeline(dir);
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const verb = res.created ? 'Initialized' : 'Verified existing';
        console.log(`${verb} ${res.relPath} (${res.existingCount} existing event(s))`);
      }
    } else if (sub === 'log') {
      const res = logTimelineEvent(dir, {
        type: flagValue('--type'),
        from: flagValue('--from'),
        to: flagValue('--to'),
        title: flagValue('--title'),
        summary: flagValue('--summary'),
        parentId: flagValue('--parent'),
        threadId: flagValue('--thread') || 'thr-general',
        threadTitle: flagValue('--thread-title'),
        artifact: flagValue('--artifact'),
        vaultTier: flagValue('--vault-tier'),
        metrics: flagValue('--metrics'),
        ts: flagValue('--ts'),
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (sub === 'list') {
      const res = listTimelineEvents(dir, {
        type: flagValue('--type'),
        threadId: flagValue('--thread'),
      });
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        process.stdout.write(formatTimelineList(res));
      }
    } else if (sub === 'verify') {
      const res = verifyTimeline(dir);
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        process.stdout.write(formatTimelineVerify(res));
      }
      if (!res.valid) process.exit(1);
    } else {
      console.error(`Unknown timeline action: ${sub}`);
      printHelp();
      process.exit(1);
    }
  } else if (cmd === 'handoff') {
    const sub = args[1] || 'apply';
    if (sub !== 'apply') {
      console.error(`Unknown handoff action: ${sub}`);
      printHelp();
      process.exit(1);
    }
    const dir = args[2] && !args[2].startsWith('-') ? args[2] : flagValue('--dir') || process.cwd();
    const fileArg = flagValue('--file');
    const jsonArg = flagValue('--json');
    const wantsStdin = args.slice(2).includes('-') || hasFlag('--stdin') || fileArg === '-';

    if (jsonArg !== null && fileArg !== null) {
      throw new Error('Specify only one of --file or --json for `handoff apply`.');
    }

    let rawInput;
    if (jsonArg !== null) {
      rawInput = jsonArg;
    } else if (fileArg && fileArg !== '-') {
      const absFile = path.resolve(fileArg);
      if (!fs.existsSync(absFile)) {
        throw new Error(`Handoff input file not found: ${absFile}`);
      }
      rawInput = fs.readFileSync(absFile, 'utf8');
    } else if (wantsStdin || !process.stdin.isTTY) {
      rawInput = fs.readFileSync(0, 'utf8');
    } else {
      throw new Error('Missing input: pass --file <path>, --json \'<json>\', or - (stdin).');
    }

    const res = applyHandoffRequests(dir, rawInput, { dryRun: hasFlag('--dry-run') });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'council-lint') {
    const dir = args[1] && !args[1].startsWith('-') ? args[1] : flagValue('--dir') || process.cwd();
    const res = lintCouncilDirectory(dir, {
      publicMode: hasFlag('--public'),
      strict: hasFlag('--strict'),
      blocklistPath: flagValue('--blocklist') || null,
    });
    if (hasFlag('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      process.stdout.write(formatCouncilLintSummary(res));
    }
    if (!res.valid) process.exit(1);
  } else if (cmd === 'ideate') {
    const sub = args[1] || 'audit';
    const dir = args[2] && !args[2].startsWith('-') ? args[2] : flagValue('--dir') || process.cwd();
    const slug = flagValue('--slug');

    if (sub === 'init') {
      const constraintMulti = flagValues('--constraint');
      const constraintsRaw = flagValue('--constraints');
      const constraints =
        constraintMulti.length > 0
          ? [
              ...(constraintsRaw ? constraintsRaw.split(',').map((s) => s.trim()).filter(Boolean) : []),
              ...constraintMulti,
            ]
          : constraintsRaw || [];

      const lensMulti = flagValues('--lens');
      const lensesRaw = flagValue('--lenses');
      const lenses =
        lensMulti.length > 0
          ? [
              ...(lensesRaw ? lensesRaw.split(',').map((s) => s.trim()).filter(Boolean) : []),
              ...lensMulti,
            ]
          : lensesRaw || null;

      const res = initIdeationRun(dir, {
        slug,
        theme: flagValue('--theme'),
        constraints,
        antiPortfolioPath: flagValue('--anti-portfolio'),
        lenses,
        force: hasFlag('--force'),
        createdAt: flagValue('--created-at'),
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (sub === 'log') {
      const sourceMulti = flagValues('--source');
      const sourcesRaw = flagValue('--sources');
      const sources =
        sourceMulti.length > 0
          ? [
              ...(sourcesRaw ? sourcesRaw.split(',').map((s) => s.trim()).filter(Boolean) : []),
              ...sourceMulti,
            ]
          : sourcesRaw || [];

      const killReasonMulti = flagValues('--kill-reason');
      const killReasonsRaw = flagValue('--kill-reasons');
      const killReasons =
        killReasonMulti.length > 0
          ? [
              ...(killReasonsRaw ? killReasonsRaw.split(';').map((s) => s.trim()).filter(Boolean) : []),
              ...killReasonMulti,
            ]
          : killReasonsRaw || [];

      const res = logIdeationPass(dir, {
        slug,
        pass: flagValue('--pass'),
        passName: flagValue('--pass-name'),
        authorType: flagValue('--author-type'),
        actor: flagValue('--actor'),
        lens: flagValue('--lens'),
        summary: flagValue('--summary'),
        sources,
        candidatesIn: flagValue('--candidates-in') ?? 0,
        candidatesOut: flagValue('--candidates-out') ?? 0,
        killedCount: flagValue('--killed') ?? flagValue('--killed-count'),
        killReasons,
        humanRationale: flagValue('--human-rationale'),
        ts: flagValue('--ts'),
      });
      console.log(JSON.stringify(res, null, 2));
    } else if (sub === 'audit') {
      const res = auditIdeationRun(dir, {
        slug,
        strict: hasFlag('--strict'),
      });
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        process.stdout.write(formatIdeateAudit(res));
      }
      if (!res.ok) process.exit(1);
    } else if (sub === 'seal') {
      const res = sealIdeationRun(dir, {
        slug,
        strict: hasFlag('--strict'),
        keyEnv: flagValue('--key-env'),
        logTimeline: hasFlag('--log-timeline'),
        sealedAt: flagValue('--sealed-at'),
      });
      if (hasFlag('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        process.stdout.write(formatIdeateSeal(res));
      }
    } else {
      console.error(`Unknown ideate action: ${sub}`);
      printHelp();
      process.exit(1);
    }
  } else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err?.message || err}`);
  process.exit(1);
}
