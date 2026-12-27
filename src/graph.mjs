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

function isStrictEvaluatorNode(node) {
  return Boolean(node && node.type === 'evaluator');
}

function isStrictGateNode(node) {
  return Boolean(node && (node.type === 'gate' || node.type === 'human_gate'));
}

function isProducingNode(node) {
  return Boolean(node && (node.type === 'task' || node.type === 'loop'));
}

function isEvaluatorNode(node, strict = false) {
  if (strict) return isStrictEvaluatorNode(node);
  return Boolean(node && (node.type === 'evaluator' || node.role === 'evaluator' || node.freshContext === true));
}

function isGateNode(node, strict = false) {
  if (strict) return isStrictGateNode(node);
  return Boolean(
    node &&
      (node.type === 'gate' ||
        node.type === 'human_gate' ||
        node.role === 'human_gate' ||
        node.role === 'gate' ||
        node.humanGate === true)
  );
}

export function validateGraph(graph, { strictGates = false } = {}) {
  const errors = [];
  const warnings = [];
  const emptyReachability = {
    terminalNodes: [],
    terminalsBypassingEvaluator: [],
    terminalsBypassingGate: [],
    disconnectedGates: [],
    evaluatorsWithoutUpstreamWork: [],
    gatesWithUnevaluatedInputs: [],
    dualRoleNodes: [],
    allTerminalsEvaluated: false,
    allTerminalsGated: false,
    passed: false,
  };

  if (!graph || typeof graph !== 'object') {
    return {
      valid: false,
      strictGates: Boolean(strictGates),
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
      strictGates: Boolean(strictGates),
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
    const hasInvalidMaxRetries =
      node.onFail &&
      (!Number.isInteger(node.maxRetries) || !Number.isFinite(node.maxRetries) || node.maxRetries < 1);
    if (hasInvalidMaxRetries) {
      const msg = `Node "${node.id}" defines onFail="${node.onFail}" without a positive finite integer maxRetries (risk of infinite return-edge loop).`;
      if (strictGates) {
        errors.push(msg);
      } else {
        warnings.push(msg);
      }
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

  // Strict distinct typed evaluator/gate checks & full-path topological ordering
  const allNodes = [...byId.values()];
  const hasStrictEvaluator = allNodes.some((n) => isStrictEvaluatorNode(n));
  const hasStrictGate = allNodes.some((n) => isStrictGateNode(n));
  const hasAnyEvaluator = allNodes.some((n) => isEvaluatorNode(n, false));
  const hasAnyGate = allNodes.some((n) => isGateNode(n, false));

  if (!(strictGates ? hasStrictEvaluator : hasAnyEvaluator)) {
    warnings.push(
      'No independent typed evaluator node (type="evaluator") detected.'
    );
  }
  if (!(strictGates ? hasStrictGate : hasAnyGate)) {
    warnings.push('No explicit typed approval/release gate node (type="gate" or "human_gate") declared.');
  }

  const terminalNodes = [...byId.keys()]
    .filter((id) => (dependents.get(id) || []).length === 0)
    .sort();
  const terminalsBypassingEvaluator = [];
  const terminalsBypassingGate = [];
  const disconnectedGates = [];
  const evaluatorsWithoutUpstreamWork = [];
  const gatesWithUnevaluatedInputs = [];
  const dualRoleNodes = [];

  if (!hasCycle && byId.size > 0) {
    // Flag single nodes attempting to claim both evaluator and humanGate roles
    for (const node of allNodes) {
      const claimsEval = node.type === 'evaluator' || node.role === 'evaluator' || node.freshContext === true;
      const claimsGate =
        node.type === 'gate' ||
        node.type === 'human_gate' ||
        node.role === 'gate' ||
        node.role === 'human_gate' ||
        node.humanGate === true;
      if (claimsEval && claimsGate) {
        dualRoleNodes.push(node.id);
      }
    }

    // Detect floating gates completely disconnected from upstream work and downstream delivery
    for (const node of allNodes) {
      if (isStrictGateNode(node)) {
        const deps = Array.isArray(node.dependsOn) ? node.dependsOn.filter((d) => byId.has(d)) : [];
        const outs = dependents.get(node.id) || [];
        if (deps.length === 0 && outs.length === 0 && byId.size > 1) {
          disconnectedGates.push(node.id);
        }
      }
    }

    // Full-path topological dataflow analysis (universal across ALL upstream paths):
    //   Every producing node (task|loop) reaching a gate or terminal MUST have a distinct
    //   type="evaluator" strictly downstream of it AND a distinct type="gate"|"human_gate"
    //   strictly downstream of that evaluator.
    const nodeState = new Map();
    const topoOrder = waves.flat();

    for (const id of topoOrder) {
      const node = byId.get(id);
      const deps = (Array.isArray(node.dependsOn) ? node.dependsOn : []).filter((d) => byId.has(d));
      const isTerminal = (dependents.get(id) || []).length === 0;
      const anyDepHasWork = deps.some((d) => nodeState.get(d)?.hasWork);
      const allDepsEvaluated = deps.length > 0 && deps.every((d) => nodeState.get(d)?.evaluated);
      const allDepsGated = deps.length > 0 && deps.every((d) => nodeState.get(d)?.gated);

      if (isStrictEvaluatorNode(node)) {
        if (!anyDepHasWork) {
          evaluatorsWithoutUpstreamWork.push(id);
          nodeState.set(id, { hasWork: false, evaluated: false, gated: false });
        } else {
          nodeState.set(id, { hasWork: true, evaluated: true, gated: false });
        }
      } else if (isStrictGateNode(node)) {
        if (!anyDepHasWork || !allDepsEvaluated) {
          if (!disconnectedGates.includes(id)) {
            const unevaluatedDeps = deps.filter((d) => !nodeState.get(d)?.evaluated);
            gatesWithUnevaluatedInputs.push({
              gate: id,
              unevaluatedInputs: unevaluatedDeps,
            });
          }
          nodeState.set(id, { hasWork: anyDepHasWork, evaluated: false, gated: false });
        } else {
          nodeState.set(id, { hasWork: true, evaluated: true, gated: true });
        }
      } else if (isProducingNode(node)) {
        // Post-gate terminal action (e.g. `approval -> deploy`) preserves gated status ONLY when
        // ALL its inputs are already evaluated & gated. Any producing node before a gate (or joining
        // an unreviewed branch) produces fresh unreviewed work and resets evaluated/gated to false!
        if (isTerminal && allDepsGated && allDepsEvaluated) {
          nodeState.set(id, { hasWork: true, evaluated: true, gated: true });
        } else {
          nodeState.set(id, { hasWork: true, evaluated: false, gated: false });
        }
      } else {
        nodeState.set(id, { hasWork: anyDepHasWork, evaluated: false, gated: false });
      }
    }

    for (const tid of terminalNodes) {
      const st = nodeState.get(tid) || { hasWork: false, evaluated: false, gated: false };
      if (!st.evaluated) {
        terminalsBypassingEvaluator.push(tid);
      }
      if (!st.gated) {
        terminalsBypassingGate.push(tid);
      }
    }
  }

  const allTerminalsEvaluated =
    !hasCycle &&
    byId.size > 0 &&
    terminalNodes.length > 0 &&
    terminalsBypassingEvaluator.length === 0 &&
    evaluatorsWithoutUpstreamWork.length === 0 &&
    dualRoleNodes.length === 0;
  const allTerminalsGated =
    !hasCycle &&
    byId.size > 0 &&
    terminalNodes.length > 0 &&
    terminalsBypassingGate.length === 0 &&
    disconnectedGates.length === 0 &&
    gatesWithUnevaluatedInputs.length === 0 &&
    dualRoleNodes.length === 0;
  const gateReachability = {
    terminalNodes,
    terminalsBypassingEvaluator,
    terminalsBypassingGate,
    disconnectedGates,
    evaluatorsWithoutUpstreamWork,
    gatesWithUnevaluatedInputs,
    dualRoleNodes,
    allTerminalsEvaluated,
    allTerminalsGated,
    passed: allTerminalsEvaluated && allTerminalsGated,
  };

  const gateMessages = [];
  for (const did of dualRoleNodes) {
    gateMessages.push(
      `Node "${did}" claims both evaluator and approval gate roles; strict graphs require distinct type="evaluator" and type="gate"|"human_gate" nodes.`
    );
  }
  for (const eid of evaluatorsWithoutUpstreamWork) {
    gateMessages.push(
      `Evaluator node "${eid}" has no upstream producing task/loop node (evaluator cannot run before the work it reviews).`
    );
  }
  for (const gid of disconnectedGates) {
    gateMessages.push(
      `Gate node "${gid}" is disconnected from the delivery graph (no upstream dependencies or downstream consumers).`
    );
  }
  for (const entry of gatesWithUnevaluatedInputs) {
    gateMessages.push(
      `Gate node "${entry.gate}" receives unevaluated upstream input(s): ${
        entry.unevaluatedInputs.length > 0 ? entry.unevaluatedInputs.join(', ') : 'none'
      } (every input to a gate must pass through a type="evaluator" downstream of work first).`
    );
  }
  for (const tid of terminalsBypassingEvaluator) {
    gateMessages.push(
      `Terminal node "${tid}" has an unreviewed path bypassing a distinct type="evaluator" node downstream of all producing work.`
    );
  }
  for (const tid of terminalsBypassingGate) {
    gateMessages.push(
      `Terminal node "${tid}" bypasses a distinct type="gate"|"human_gate" node downstream of an evaluator.`
    );
  }

  if (strictGates) {
    errors.push(...gateMessages);
  } else if (gateMessages.length > 0 && (hasAnyEvaluator || hasAnyGate)) {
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
