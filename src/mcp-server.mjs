/**
 * HarnessKit v1.1 — Zero-Dependency Local Stdio MCP Server (JSON-RPC 2.0).
 *
 * Exposes 8 deterministic Agent Harness, Verification Loop, DAG Graph, and
 * Multi-Department Sub-Harness tools over standard MCP stdio.
 */

import readline from 'node:readline';
import { auditRepo, formatAuditMarkdown } from './audit.mjs';
import { scaffoldRepo } from './scaffold.mjs';
import { validateGraphFile } from './graph.mjs';
import { FAILURE_LAYERS, logFailureAttribution, recordLoopIteration } from './convergence.mjs';
import {
  DEFAULT_DEPARTMENTS,
  VALID_OUTCOMES,
  recordDepartmentOutcome,
  scaffoldSubharnesses,
  validateSubharnesses,
} from './subharness.mjs';

export const SERVER_INFO = {
  name: 'harnesskit',
  version: '1.1.0',
};

export const TOOLS = [
  {
    name: 'harness_audit_repo',
    description:
      'Audits a repository against Levels 0-7 of Anthropic Harness, Loop & Graph Engineering. Detects non-deterministic hard rules trapped in CLAUDE.md/AGENTS.md, polyglot monorepo scripts, missing deny walls, Stop hooks, circuit-breakers, DAG graphs, and failure ledgers.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Absolute or relative path to the target repository directory (defaults to current working directory).',
        },
        format: {
          type: 'string',
          enum: ['markdown', 'json'],
          description: 'Output format (defaults to markdown).',
        },
      },
    },
  },
  {
    name: 'harness_scaffold_repo',
    description:
      'Scaffolds production Level 7 HarnessKit files into a repository: .claude/settings.json deny walls + exit-code-2 Stop hook, .harness/verify-loop.mjs oscillation circuit-breaker, .harness/graph.json DAG, features.json, progress.md, init.sh, and failure-log.jsonl.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Path to the repository to scaffold (defaults to current working directory).',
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
      'Scaffolds isolated multi-department sub-harnesses (engineering, marketing, finance, compliance) under .harness/subharnesses/<dept>/ with scoped permission contracts, <2 KB ICM CONTEXT.md routers, approval gates, and persistent memory.jsonl write-back logs.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: { type: 'string', description: 'Target repository root (defaults to cwd).' },
        departments: {
          type: 'array',
          items: { type: 'string' },
          description: `List of department names (default: ${DEFAULT_DEPARTMENTS.join(', ')}).`,
        },
        dryRun: { type: 'boolean', description: 'Preview files without writing to disk.' },
        force: { type: 'boolean', description: 'Overwrite existing sub-harness files.' },
      },
    },
  },
  {
    name: 'harness_validate_subharnesses',
    description:
      'Audits .harness/subharnesses/ for permission isolation (ensuring non-engineering departments cannot write to src/ or migrations/ and every department blocks .env*), <2 KB ICM context ceilings, and valid memory.jsonl feedback logs.',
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
      'Writes a structured department task outcome back to .harness/subharnesses/<dept>/memory.jsonl and returns rolling pass rate and recent lessons for continuous company-OS learning.',
    inputSchema: {
      type: 'object',
      required: ['department', 'task', 'outcome'],
      properties: {
        repoDir: { type: 'string', description: 'Target repository root (defaults to cwd).' },
        department: { type: 'string', description: 'Department name (e.g. engineering, marketing, finance, compliance).' },
        task: { type: 'string', description: 'Short task title or ticket key.' },
        outcome: { type: 'string', enum: VALID_OUTCOMES, description: 'Task result: pass, fail, or blocked.' },
        metricDelta: { type: 'string', description: 'Optional quantitative impact (e.g. "+15 trials" or "10/10 tests pass").' },
        lesson: { type: 'string', description: 'Key takeaway written back to department memory.' },
        nextRule: { type: 'string', description: 'Optional rule or guardrail to enforce on future runs.' },
      },
    },
  },
];

export function handleToolCall(name, args = {}) {
  const cwd = process.cwd();
  switch (name) {
    case 'harness_audit_repo': {
      const report = auditRepo(args.repoDir || cwd);
      const text = args.format === 'json' ? JSON.stringify(report, null, 2) : formatAuditMarkdown(report);
      return { content: [{ type: 'text', text }] };
    }
    case 'harness_scaffold_repo': {
      const res = scaffoldRepo(args.repoDir || cwd, {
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
