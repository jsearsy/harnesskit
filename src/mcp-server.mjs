/**
 * HarnessKit v1.2.3 — Zero-Dependency Local Stdio MCP Server (JSON-RPC 2.0).
 *
 * Exposes 11 deterministic Agent Harness, Progressive Cold-Start, Verification Loop,
 * DAG Graph, Enforced Multi-Department Sub-Harness, and Visual HUD Snapshot tools
 * over standard MCP stdio.
 */

import readline from 'node:readline';
import { auditRepo, formatAuditMarkdown, formatAuditSummary } from './audit.mjs';
import {
  VALID_TIERS,
  formatQuickstartSummary,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from './scaffold.mjs';
import { validateGraphFile } from './graph.mjs';
import { FAILURE_LAYERS, logFailureAttribution, recordLoopIteration } from './convergence.mjs';
import {
  CSUITE_DEPARTMENTS,
  DEFAULT_DEPARTMENTS,
  SUBHARNESS_PRESETS,
  VALID_OUTCOMES,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from './subharness.mjs';
import { exportHudSnapshot } from './snapshot.mjs';

export const SERVER_INFO = {
  name: 'harnesskit',
  version: '1.2.3',
};

export const TOOLS = [
  {
    name: 'harness_audit_repo',
    description:
      'Audits a repository against Levels 0-7 of Anthropic Harness, Loop & Graph Engineering. Detects non-deterministic hard rules trapped in CLAUDE.md/AGENTS.md, un-gitignored .harness/operator.local.json leaks, missing deny walls, Stop hooks, circuit-breakers, DAG graphs, native .claude/agents/<dept>.md definitions, and runtime delegation evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Absolute or relative path to the target repository directory (defaults to current working directory).',
        },
        format: {
          type: 'string',
          enum: ['markdown', 'summary', 'json'],
          description: 'Output format (defaults to markdown).',
        },
      },
    },
  },
  {
    name: 'harness_quickstart_repo',
    description:
      'Scaffolds a zero-jargon Day-1 Level 4 Starter Pack ONLY (.claude/settings.json deny walls + exit-code-2 Stop hook, .harness/verify-loop.mjs, .harness/progress.md, .harness/operator.local.json.example, and .gitignore entry) with a plain-English before/after maturity summary.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Path to the repository to quickstart (defaults to current working directory).',
        },
        dryRun: {
          type: 'boolean',
          description: 'If true, preview starter files without modifying disk.',
        },
        force: {
          type: 'boolean',
          description: 'If true, overwrite existing starter files.',
        },
        format: {
          type: 'string',
          enum: ['summary', 'json'],
          description: 'Output format: plain-English summary or structured JSON (defaults to json).',
        },
      },
    },
  },
  {
    name: 'harness_upgrade_tier',
    description:
      'Progressively promotes a repository across HarnessKit tiers without clobbering customized files: starter (L4 safety net) -> team (L6 DAG graph, handoff files, native builder & read-only reviewer .claude/agents/) -> org (L7 failure-log, 5 department sub-harnesses including product, native .claude/agents/<dept>.md, and coordinator contract).',
    inputSchema: {
      type: 'object',
      required: ['tier'],
      properties: {
        repoDir: {
          type: 'string',
          description: 'Path to the repository to upgrade (defaults to current working directory).',
        },
        tier: {
          type: 'string',
          enum: VALID_TIERS,
          description: 'Target tier: starter (L4), team (L6), or org (L7).',
        },
        departments: {
          type: 'array',
          items: { type: 'string' },
          description: `Optional department list for org tier (default: ${DEFAULT_DEPARTMENTS.join(', ')}; c-suite preset: ${CSUITE_DEPARTMENTS.join(', ')}).`,
        },
        preset: {
          type: 'string',
          enum: Object.keys(SUBHARNESS_PRESETS),
          description: 'Optional sub-harness preset for org tier ("default" = 5 operational departments, "c-suite" = 6 departments adding ceo + PROPOSAL_TEMPLATE.md).',
        },
        dryRun: {
          type: 'boolean',
          description: 'If true, preview files without modifying disk.',
        },
        force: {
          type: 'boolean',
          description: 'If true, overwrite existing customized files.',
        },
      },
    },
  },
  {
    name: 'harness_scaffold_repo',
    description:
      'Scaffolds HarnessKit files into a repository. Optionally accepts tier (starter|team|org) for progressive rollout, or defaults to full Level 7 core scaffolding (.claude/settings.json, verify-loop.mjs, graph.json, features.json, progress.md, init.sh, failure-log.jsonl).',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Path to the repository to scaffold (defaults to current working directory).',
        },
        tier: {
          type: 'string',
          enum: VALID_TIERS,
          description: 'Optional progressive tier: starter (L4), team (L6), or org (L7).',
        },
        dryRun: {
          type: 'boolean',
          description: 'If true, preview files without modifying disk.',
        },
        force: {
          type: 'boolean',
          description: 'If true, overwrite existing .harness/* files.',
        },
      },
    },
  },
  {
    name: 'harness_validate_graph',
    description:
      'Validates a .harness/graph.json DAG execution graph: detects dependency cycles, checks Generator-Evaluator separation and human gates, computes parallel execution waves, and renders a Mermaid flowchart.',
    inputSchema: {
      type: 'object',
      properties: {
        graphPath: {
          type: 'string',
          description: 'Path to graph JSON file (defaults to .harness/graph.json).',
        },
      },
    },
  },
  {
    name: 'harness_check_convergence',
    description:
      'Records one verification loop iteration and detects whether the loop is converging, stalled on the same error signature, or oscillating (A->B->A->B), tripping the circuit-breaker before burning token budget.',
    inputSchema: {
      type: 'object',
      required: ['exitCode'],
      properties: {
        repoDir: { type: 'string', description: 'Repository root path (defaults to cwd).' },
        command: { type: 'string', description: 'Verification command executed (e.g. npm test).' },
        exitCode: { type: 'integer', description: 'Exit code returned by verification command.' },
        output: { type: 'string', description: 'Truncated stdout/stderr diagnostic output.' },
        maxIterations: { type: 'integer', description: 'Hard max iterations cap (default 8).' },
        maxSameError: { type: 'integer', description: 'Max consecutive identical error hashes (default 3).' },
      },
    },
  },
  {
    name: 'harness_log_failure',
    description:
      'Appends a Level 7 failure-attribution record to .harness/failure-log.jsonl attributing an agent failure to the exact owning layer (prompt, context, harness, loop, or graph) and returns recurring-layer counts.',
    inputSchema: {
      type: 'object',
      required: ['layer', 'symptom'],
      properties: {
        repoDir: { type: 'string', description: 'Repository root path (defaults to cwd).' },
        layer: { type: 'string', enum: FAILURE_LAYERS, description: 'Architecture layer that owned the failure.' },
        symptom: { type: 'string', description: 'Observed failure symptom.' },
        rootCause: { type: 'string', description: 'Root cause analysis.' },
        fixArtifact: { type: 'string', description: 'File or rule updated to prevent recurrence.' },
        taskId: { type: 'string', description: 'Optional feature or issue identifier.' },
      },
    },
  },
  {
    name: 'harness_scaffold_subharnesses',
    description:
      'Scaffolds isolated multi-department sub-harnesses (default 5-dept or --preset c-suite with ceo) under .harness/subharnesses/<dept>/ with explicit humanGate boundaries, <2 KB ICM CONTEXT.md routers, native .claude/agents/<dept>.md definitions, HANDOFF_WRITE_REQUEST persistence for read-only agents, <1 KB coordinator contract, and memory.jsonl logs.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: { type: 'string', description: 'Target repository root (defaults to cwd).' },
        preset: {
          type: 'string',
          enum: Object.keys(SUBHARNESS_PRESETS),
          description: 'Optional preset: "default" (5 operational departments) or "c-suite" (6 departments adding ceo + PROPOSAL_TEMPLATE.md).',
        },
        departments: {
          type: 'array',
          items: { type: 'string' },
          description: `List of department names (default: ${DEFAULT_DEPARTMENTS.join(', ')}; c-suite: ${CSUITE_DEPARTMENTS.join(', ')}).`,
        },
        dryRun: { type: 'boolean', description: 'Preview files without writing to disk.' },
        force: { type: 'boolean', description: 'Overwrite existing sub-harness files.' },
      },
    },
  },
  {
    name: 'harness_validate_subharnesses',
    description:
      'Audits .harness/subharnesses/ for permission isolation, native .claude/agents/<dept>.md presence (L7_NATIVE_AGENTS_PRESENT), runtime delegation evidence in memory.jsonl beyond init (L7_RUNTIME_DELEGATION_EVIDENCE), and <2 KB ICM context ceilings.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: { type: 'string', description: 'Target repository root (defaults to cwd).' },
      },
    },
  },
  {
    name: 'harness_log_outcome',
    description:
      'Writes a structured department task outcome (with optional agentId & delegatedBy metadata) back to .harness/subharnesses/<dept>/memory.jsonl and returns rolling pass rate and recent lessons for continuous company-OS learning.',
    inputSchema: {
      type: 'object',
      required: ['department', 'task', 'outcome'],
      properties: {
        repoDir: { type: 'string', description: 'Target repository root (defaults to cwd).' },
        department: { type: 'string', description: 'Department name (e.g. engineering, product, marketing, finance, compliance).' },
        task: { type: 'string', description: 'Short task title or ticket key.' },
        outcome: { type: 'string', enum: VALID_OUTCOMES, description: 'Task result: pass, fail, or blocked.' },
        metricDelta: { type: 'string', description: 'Optional quantitative impact (e.g. "+15 trials" or "10/10 tests pass").' },
        lesson: { type: 'string', description: 'Key takeaway written back to department memory.' },
        nextRule: { type: 'string', description: 'Optional rule or guardrail to enforce on future runs.' },
        agentId: { type: 'string', description: 'Optional sub-agent identifier that executed the task.' },
        delegatedBy: { type: 'string', description: 'Optional coordinator or caller that delegated the task.' },
      },
    },
  },
  {
    name: 'harness_export_snapshot',
    description:
      'Exports a self-contained .harness/hud-snapshot.json matching HarnessKit HUD PWA Import Snapshot schema (subharnesses, CONTEXT.md sizes, memory.jsonl, failure-log.jsonl, graph.json, progress.md summary, .claude/agents/*.md). Checks .harness/operator.local.json presence/gitignore ONLY without ever reading private contents.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Target repository root (defaults to current working directory).',
        },
        outputPath: {
          type: 'string',
          description: 'Optional output JSON path (defaults to .harness/hud-snapshot.json inside repoDir).',
        },
        repoName: {
          type: 'string',
          description: 'Optional display label for the repository inside HarnessKit HUD.',
        },
        writeFile: {
          type: 'boolean',
          description: 'Whether to write the snapshot JSON file to disk (defaults to true).',
        },
      },
    },
  },
];

export function handleToolCall(name, args = {}) {
  const cwd = process.cwd();
  switch (name) {
    case 'harness_audit_repo': {
      const report = auditRepo(args.repoDir || cwd);
      const text =
        args.format === 'json'
          ? JSON.stringify(report, null, 2)
          : args.format === 'summary'
            ? formatAuditSummary(report)
            : formatAuditMarkdown(report);
      return { content: [{ type: 'text', text }] };
    }
    case 'harness_quickstart_repo': {
      const res = quickstartRepo(args.repoDir || cwd, {
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      const text =
        args.format === 'summary' ? formatQuickstartSummary(res) : JSON.stringify(res, null, 2);
      return { content: [{ type: 'text', text }] };
    }
    case 'harness_upgrade_tier': {
      const res = upgradeRepo(args.repoDir || cwd, {
        tier: args.tier,
        departments: args.departments,
        preset: args.preset,
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_scaffold_repo': {
      const res = scaffoldRepo(args.repoDir || cwd, {
        tier: args.tier || null,
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_validate_graph': {
      const res = validateGraphFile(args.graphPath || '.harness/graph.json');
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_check_convergence': {
      const res = recordLoopIteration(args.repoDir || cwd, {
        command: args.command || 'verify',
        exitCode: Number(args.exitCode),
        output: args.output || '',
        maxIterations: args.maxIterations ? Number(args.maxIterations) : 8,
        maxSameError: args.maxSameError ? Number(args.maxSameError) : 3,
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_log_failure': {
      const res = logFailureAttribution(args.repoDir || cwd, {
        layer: args.layer,
        symptom: args.symptom,
        rootCause: args.rootCause || '',
        fixArtifact: args.fixArtifact || '',
        taskId: args.taskId || '',
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_scaffold_subharnesses': {
      const res = scaffoldSubharnesses(args.repoDir || cwd, {
        preset: args.preset,
        departments: args.departments,
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_validate_subharnesses': {
      const res = validateSubharnesses(args.repoDir || cwd);
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_log_outcome': {
      const res = recordDepartmentOutcome(args.repoDir || cwd, {
        department: args.department,
        task: args.task,
        outcome: args.outcome,
        metricDelta: args.metricDelta || '',
        lesson: args.lesson || '',
        nextRule: args.nextRule || '',
        agentId: args.agentId || '',
        delegatedBy: args.delegatedBy || '',
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_export_snapshot': {
      const res = exportHudSnapshot(args.repoDir || cwd, {
        outputPath: args.outputPath || null,
        repoName: args.repoName || null,
        writeFile: args.writeFile !== undefined ? Boolean(args.writeFile) : true,
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }

    if (method === 'tools/call') {
      const result = handleToolCall(params?.name, params?.arguments || {});
      return { jsonrpc: '2.0', id, result };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err?.message || String(err) }],
      },
    };
  }
}

export function startStdioMcpServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        }) + '\n'
      );
      return;
    }
    const resp = handleJsonRpcMessage(parsed);
    if (resp) {
      process.stdout.write(JSON.stringify(resp) + '\n');
    }
  });
}
