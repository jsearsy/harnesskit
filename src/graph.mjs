/**
 * HarnessKit — Explicit DAG Execution Graph Validator, Planner & Mermaid Visualizer.
 *
 * Implements Level 5-6 Graph Engineering:
 *   - Validates node schema, dependency edges, and acyclicity (Kahn's topological sort)
 *   - Computes parallel execution waves so independent branches run concurrently
 *   - Enforces Anthropic Generator-Evaluator separation & human gates for mutating graphs
 *   - Renders a live Mermaid flowchart for READMEs, PRs, and architecture docs
 */

import fs from 'node:fs';
import path from 'node:path';

const VALID_NODE_TYPES = new Set(['task', 'loop', 'evaluator', 'gate', 'human_gate']);

function isEvaluatorNode(node) {
  return Boolean(node && (node.type === 'evaluator' || node.role === 'evaluator' || node.freshContext === true));
}

function isGateNode(node) {
  return Boolean(
    node &&
      (node.type === 'gate' ||
        node.type === 'human_gate' ||
        node.role === 'human_gate' ||
        node.role === 'gate' ||
        node.humanGate === true)
  );
}

function computeAncestorsInclusive(nodeId, byId) {
  const visited = new Set();
  const stack = [nodeId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur) || !byId.has(cur)) continue;
    visited.add(cur);
    const deps = Array.isArray(byId.get(cur).dependsOn) ? byId.get(cur).dependsOn : [];
    for (const dep of deps) {
      if (byId.has(dep) && !visited.has(dep)) {
        stack.push(dep);
      }
    }
  }
  return visited;
}

export function validateGraph(graph, { strictGates = false } = {}) {
  const errors = [];
  const warnings = [];
  const emptyReachability = {
    terminalNodes: [],
    terminalsBypassingEvaluator: [],
    terminalsBypassingGate: [],
    disconnectedGates: [],
    allTerminalsEvaluated: false,
    allTerminalsGated: false,
    passed: false,
  };

  if (!graph || typeof graph !== 'object') {
    return {
      valid: false,
      nodeCount: 0,
      waveCount: 0,
      errors: ['Graph must be a JSON object'],
      warnings,
      waves: [],
      gateReachability: emptyReachability,
      mermaid: '',
    };
  }
  if (!Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    return {
      valid: false,
      nodeCount: 0,
      waveCount: 0,
      errors: ['Graph must define a non-empty "nodes" array'],
      warnings,
      waves: [],
      gateReachability: emptyReachability,
      mermaid: '',
    };
  }

  const byId = new Map();
  for (const node of graph.nodes) {
    if (!node || typeof node.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(node.id)) {
      errors.push(`Invalid node id: ${JSON.stringify(node?.id)}`);
      continue;
    }
    if (byId.has(node.id)) {
      errors.push(`Duplicate node id: "${node.id}"`);
      continue;
    }
    if (!VALID_NODE_TYPES.has(node.type)) {
      errors.push(`Node "${node.id}" has invalid type "${node.type}" (expected task|loop|evaluator|gate|human_gate)`);
    }
    byId.set(node.id, node);
  }

  // Validate dependency edges and failure return edges
  const inDegree = new Map();
  const dependents = new Map();
  for (const id of byId.keys()) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }

  for (const node of byId.values()) {
    const deps = Array.isArray(node.dependsOn) ? node.dependsOn : [];
    for (const dep of deps) {
      if (!byId.has(dep)) {
        errors.push(`Node "${node.id}" depends on unknown node "${dep}"`);
      } else if (dep === node.id) {
        errors.push(`Node "${node.id}" cannot depend on itself`);
      } else {
        inDegree.set(node.id, inDegree.get(node.id) + 1);
        dependents.get(dep).push(node.id);
      }
    }

    if (node.onFail && !byId.has(node.onFail)) {
      errors.push(`Node "${node.id}" has onFail return target "${node.onFail}" which does not exist`);
    }
    if (node.onFail && (!Number.isInteger(node.maxRetries) || node.maxRetries < 1)) {
      warnings.push(
        `Node "${node.id}" defines onFail="${node.onFail}" without a positive integer maxRetries (risk of infinite return-edge loop).`
      );
    }
  }

  // Topological sort into parallel waves (Kahn's algorithm)
  const waves = [];
  let frontier = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id).sort();
  let visited = 0;

  while (frontier.length > 0) {
    waves.push(frontier);
    visited += frontier.length;
    const next = [];
    for (const id of frontier) {
      for (const child of dependents.get(id)) {
        const rem = inDegree.get(child) - 1;
        inDegree.set(child, rem);
        if (rem === 0) next.push(child);
      }
    }
    frontier = next.sort();
  }

  const hasCycle = visited !== byId.size;
  if (hasCycle) {
    const stuck = [...inDegree.entries()].filter(([, d]) => d > 0).map(([id]) => id);
    errors.push(`Dependency cycle detected involving nodes: ${stuck.join(', ')}`);
  }

  // Best-practice checks & topological evaluator/gate reachability (Anthropic Level 5-6)
  const allNodes = [...byId.values()];
  const hasFreshEvaluator = allNodes.some(isEvaluatorNode);
  if (!hasFreshEvaluator) {
    warnings.push(
      'No independent fresh-context evaluator node detected (Anthropic recommends separating Generator and Evaluator contexts).'
    );
  }

  const hasGate = allNodes.some(isGateNode);
  if (!hasGate) {
    warnings.push('No explicit approval/release gate node declared.');
  }

  const terminalNodes = [...byId.keys()]
    .filter((id) => (dependents.get(id) || []).length === 0)
    .sort();
  const terminalsBypassingEvaluator = [];
  const terminalsBypassingGate = [];
  const disconnectedGates = [];

  if (!hasCycle && byId.size > 0) {
    // Detect floating gates completely disconnected from upstream work and downstream delivery
    for (const node of allNodes) {
      if (isGateNode(node)) {
        const deps = Array.isArray(node.dependsOn) ? node.dependsOn.filter((d) => byId.has(d)) : [];
        const outs = dependents.get(node.id) || [];
        if (deps.length === 0 && outs.length === 0 && byId.size > 1) {
          disconnectedGates.push(node.id);
        }
      }
    }

    for (const tid of terminalNodes) {
      const ancestors = computeAncestorsInclusive(tid, byId);
      const reachedEval = [...ancestors].some((aid) => isEvaluatorNode(byId.get(aid)));
      const reachedGate = [...ancestors].some((aid) => isGateNode(byId.get(aid)));
      if (!reachedEval) {
        terminalsBypassingEvaluator.push(tid);
      }
      if (!reachedGate) {
        terminalsBypassingGate.push(tid);
      }
    }
  }

  const allTerminalsEvaluated =
    !hasCycle && byId.size > 0 && terminalNodes.length > 0 && terminalsBypassingEvaluator.length === 0;
  const allTerminalsGated =
    !hasCycle &&
    byId.size > 0 &&
    terminalNodes.length > 0 &&
    terminalsBypassingGate.length === 0 &&
    disconnectedGates.length === 0;
  const gateReachability = {
    terminalNodes,
    terminalsBypassingEvaluator,
    terminalsBypassingGate,
    disconnectedGates,
    allTerminalsEvaluated,
    allTerminalsGated,
    passed: allTerminalsEvaluated && allTerminalsGated,
  };

  const gateMessages = [];
  for (const gid of disconnectedGates) {
    gateMessages.push(
      `Gate node "${gid}" is disconnected from the delivery graph (no upstream dependencies or downstream consumers).`
    );
  }
  for (const tid of terminalsBypassingEvaluator) {
    gateMessages.push(
      `Terminal node "${tid}" bypasses an independent evaluator node (not topologically downstream of any evaluator).`
    );
  }
  for (const tid of terminalsBypassingGate) {
    gateMessages.push(
      `Terminal node "${tid}" bypasses an approval/release gate node (not topologically downstream of or terminating in a gate/human_gate).`
    );
  }

  if (strictGates) {
    errors.push(...gateMessages);
  } else if (gateMessages.length > 0 && (hasFreshEvaluator || hasGate)) {
    // Only emit reachability warnings when a gate/evaluator exists yet a critical path bypasses it
    // (graphs with neither already emitted the missing-evaluator/missing-gate warnings above)
    warnings.push(...gateMessages);
  }

  const mermaid = renderGraphMermaid(graph, byId);

  return {
    valid: errors.length === 0,
    strictGates: Boolean(strictGates),
    nodeCount: byId.size,
    waveCount: waves.length,
    waves,
    gateReachability,
    errors,
    warnings,
    mermaid,
  };
}

export function renderGraphMermaid(graph, byId = null) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const map = byId || new Map(nodes.map((n) => [n.id, n]));
  const lines = ['flowchart LR'];

  for (const n of nodes) {
    const label = `${n.id}: ${n.title || n.type}`.replace(/"/g, "'");
    if (isGateNode(n)) {
      lines.push(`  ${n.id}{{"${label}"}}`);
    } else if (isEvaluatorNode(n)) {
      lines.push(`  ${n.id}(["${label}"])`);
    } else {
      lines.push(`  ${n.id}["${label}"]`);
    }
  }

  for (const n of nodes) {
    for (const dep of n.dependsOn || []) {
      if (map.has(dep)) {
        lines.push(`  ${dep} --> ${n.id}`);
      }
    }
    if (n.onFail && map.has(n.onFail)) {
      const cap = n.maxRetries ? `max ${n.maxRetries}x` : 'retry';
      lines.push(`  ${n.id} -. "onFail (${cap})" .-> ${n.onFail}`);
    }
  }

  return lines.join('\n');
}

export function validateGraphFile(graphPath, options = {}) {
  const abs = path.resolve(graphPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Graph file not found: ${abs}`);
  }
  const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
  return { file: abs, ...validateGraph(parsed, options) };
}
