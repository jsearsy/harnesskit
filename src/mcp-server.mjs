/**
 * HarnessKit v2.0.0 — Zero-Dependency Local Stdio MCP Server (JSON-RPC 2.0).
 *
 * Read-only by default (3 tools):
 *   - harness_audit_repo
 *   - harness_validate_graph
 *   - harness_prove_guards
 *
 * Opt-in `--allow-writes` adds 4 file-writing / state tools (7 total):
 *   - harness_quickstart_repo
 *   - harness_upgrade_tier
 *   - harness_scaffold_repo
 *   - harness_check_convergence
 */

import readline from 'node:readline';
import {
  auditRepo,
  formatAuditMarkdown,
  formatAuditSummary,
  formatProveReport,
  proveRepo,
} from './audit.mjs';
import {
  VALID_TIERS,
  formatQuickstartSummary,
  quickstartRepo,
  scaffoldRepo,
  upgradeRepo,
} from './scaffold.mjs';
import { validateGraphFile } from './graph.mjs';
import { recordLoopIteration } from './convergence.mjs';

export const SERVER_INFO = {
  name: 'harnesskit',
  version: '2.0.0',
};

export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const READ_ONLY_TOOL_NAMES = new Set([
  'harness_audit_repo',
  'harness_validate_graph',
  'harness_prove_guards',
]);

export const TOOLS = [
  {
    name: 'harness_audit_repo',
    description:
      'Audits a repository against HarnessKit Levels 0-7 (Harness, Loop & Graph Engineering). Reports Enforced vs. Configured Only vs. Missing guardrails, validates .harness/graph.json acyclicity & gate reachability, catches no-op .harness/verify.cmd stubs, and scans nested CONTEXT.md/.agents/rules/*.md rule traps.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Absolute or relative path to the target repository directory (defaults to current working directory).',
        },
        strictGates: {
          type: 'boolean',
          description: 'If true, fail graph validation whenever any terminal path bypasses an independent evaluator or approval gate.',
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
    name: 'harness_validate_graph',
    description:
      'Validates a .harness/graph.json DAG execution graph: detects dependency cycles, checks topological evaluator & gate reachability (rejecting disconnected side-branch gates under strictGates), computes parallel execution waves, and renders a Mermaid flowchart.',
    inputSchema: {
      type: 'object',
      properties: {
        graphPath: {
          type: 'string',
          description: 'Path to graph JSON file (defaults to .harness/graph.json).',
        },
        strictGates: {
          type: 'boolean',
          description: 'If true, fail whenever any terminal node bypasses an evaluator or approval/human gate.',
        },
      },
    },
  },
  {
    name: 'harness_prove_guards',
    description:
      'Runs local Config Rule-Matcher Proof against .claude/settings.json deny patterns, tests $CLAUDE_PROJECT_DIR Stop-hook resolution from a nested subfolder, checks .harness/verify.cmd for no-op stubs (VERIFY_CMD_IS_NOOP), and proves strict verify-loop exits non-zero on failure without mutating source files.',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Target repository root (defaults to current working directory).',
        },
        format: {
          type: 'string',
          enum: ['json', 'text'],
          description: 'Output format: structured JSON or plain-text report (defaults to json).',
        },
      },
    },
  },
  {
    name: 'harness_quickstart_repo',
    description:
      'Scaffolds a Starter Pack (.claude/settings.json deny walls + exit-code-2 Stop hook, .harness/verify-loop.mjs, .harness/progress.md, .harness/operator.local.json.example, and .gitignore entries) with a plain-English before/after summary.',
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
      'Progressively promotes a repository across HarnessKit tiers without clobbering customized files: starter (deny walls + verify loop + progress ledger) -> team (DAG graph, init.sh, features.json, native builder & read-only reviewer .claude/agents/).',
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
          description: 'Target tier: starter or team.',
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
      'Scaffolds HarnessKit files into a repository. Supports minimal=true (only .claude/settings.json + .harness/verify-loop.mjs) or tier (starter|team).',
    inputSchema: {
      type: 'object',
      properties: {
        repoDir: {
          type: 'string',
          description: 'Path to the repository to scaffold (defaults to current working directory).',
        },
        minimal: {
          type: 'boolean',
          description: 'If true, scaffold only .claude/settings.json and .harness/verify-loop.mjs.',
        },
        tier: {
          type: 'string',
          enum: VALID_TIERS,
          description: 'Optional progressive tier: starter or team.',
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
    name: 'harness_check_convergence',
    description:
      'Records one verification loop iteration and detects whether the loop is converging, stalled on the same full-tail error signature, or oscillating (A->B->A->B), tripping the circuit-breaker before burning token budget.',
    inputSchema: {
      type: 'object',
      required: ['exitCode'],
      properties: {
        repoDir: { type: 'string', description: 'Repository root path (defaults to cwd).' },
        command: { type: 'string', description: 'Verification command executed (e.g. npm test).' },
        exitCode: { type: 'integer', description: 'Exit code returned by verification command.' },
        output: { type: 'string', description: 'Stdout/stderr diagnostic output (hashed over full 64 KB tail).' },
        taskId: { type: 'string', description: 'Optional per-task/worktree state identifier.' },
        sessionId: { type: 'string', description: 'Optional Claude Code session_id for per-session state isolation.' },
        strict: { type: 'boolean', description: 'If true, always return non-zero on failure or tripped breaker.' },
        maxIterations: { type: 'integer', description: 'Hard max iterations cap (default 8).' },
        maxSameError: { type: 'integer', description: 'Max consecutive identical error hashes (default 3).' },
      },
    },
  },
];

export function getAvailableTools({ allowWrites = false } = {}) {
  return allowWrites ? TOOLS : TOOLS.filter((t) => READ_ONLY_TOOL_NAMES.has(t.name));
}

export function handleToolCall(name, args = {}, { allowWrites = false } = {}) {
  const cwd = process.cwd();

  if (!allowWrites && !READ_ONLY_TOOL_NAMES.has(name)) {
    throw new Error(
      `Write tool "${name}" is disabled in read-only MCP mode (default). Start the server with \`harnesskit mcp --allow-writes\` to enable file-writing tools.`
    );
  }

  switch (name) {
    case 'harness_audit_repo': {
      const report = auditRepo(args.repoDir || cwd, {
        strictGates: Boolean(args.strictGates),
      });
      const text =
        args.format === 'json'
          ? JSON.stringify(report, null, 2)
          : args.format === 'summary'
            ? formatAuditSummary(report)
            : formatAuditMarkdown(report);
      return { content: [{ type: 'text', text }] };
    }
    case 'harness_validate_graph': {
      const res = validateGraphFile(args.graphPath || '.harness/graph.json', {
        strictGates: Boolean(args.strictGates),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_prove_guards': {
      const res = proveRepo(args.repoDir || cwd);
      const text = args.format === 'text' ? formatProveReport(res) : JSON.stringify(res, null, 2);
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
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_scaffold_repo': {
      const res = scaffoldRepo(args.repoDir || cwd, {
        minimal: Boolean(args.minimal),
        tier: args.tier || null,
        dryRun: Boolean(args.dryRun),
        force: Boolean(args.force),
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    case 'harness_check_convergence': {
      const res = recordLoopIteration(args.repoDir || cwd, {
        command: args.command || 'verify',
        exitCode: Number(args.exitCode),
        output: args.output || '',
        taskId: args.taskId || null,
        sessionId: args.sessionId || null,
        strict: Boolean(args.strict),
        maxIterations: args.maxIterations ? Number(args.maxIterations) : 8,
        maxSameError: args.maxSameError ? Number(args.maxSameError) : 3,
      });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export function handleJsonRpcMessage(msg, options = {}) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;
  const allowWrites = Boolean(options?.allowWrites);

  if (id === undefined || id === null) {
    return null;
  }

  try {
    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion.trim() : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : LATEST_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            ...SERVER_INFO,
            mode: allowWrites ? 'read-write' : 'read-only',
          },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: getAvailableTools({ allowWrites }) } };
    }

    if (method === 'tools/call') {
      const result = handleToolCall(params?.name, params?.arguments || {}, { allowWrites });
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

export function startStdioMcpServer({ allowWrites = false } = {}) {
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
    const resp = handleJsonRpcMessage(parsed, { allowWrites });
    if (resp) {
      process.stdout.write(JSON.stringify(resp) + '\n');
    }
  });
}
