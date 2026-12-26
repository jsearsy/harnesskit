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

const VALID_NODE_TYPES = new Set(['task', 'loop', 'evaluator', 'gate']);

export function validateGraph(graph) {
  const errors = [];
  const warnings = [];

  if (!graph || typeof graph !== 'object') {
    return { valid: false, errors: ['Graph must be a JSON object'], warnings, waves: [], mermaid: '' };
  }
  if (!Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    return { valid: false, errors: ['Graph must define a non-empty "nodes" array'], warnings, waves: [], mermaid: '' };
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
      errors.push(`Node "${node.id}" has invalid type "${node.type}" (expected task|loop|evaluator|gate)`);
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

  if (visited !== byId.size && errors.length === 0) {
    const stuck = [...inDegree.entries()].filter(([, d]) => d > 0).map(([id]) => id);
    errors.push(`Dependency cycle detected involving nodes: ${stuck.join(', ')}`);
  }

  // Best-practice warnings (Anthropic Level 5-6)
  const hasFreshEvaluator = [...byId.values()].some(
    (n) => n.type === 'evaluator' || n.role === 'evaluator' || n.freshContext === true
  );
  if (!hasFreshEvaluator) {
    warnings.push(
      'No independent fresh-context evaluator node detected (Anthropic recommends separating Generator and Evaluator contexts).'
    );
  }

  const hasGate = [...byId.values()].some((n) => n.type === 'gate');
  if (!hasGate) {
    warnings.push('No explicit approval/release gate node declared.');
  }

  const mermaid = renderGraphMermaid(graph, byId);

  return {
    valid: errors.length === 0,
    nodeCount: byId.size,
    waveCount: waves.length,
    waves,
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
    if (n.type === 'gate') {
      lines.push(`  ${n.id}{{"${label}"}}`);
    } else if (n.type === 'evaluator') {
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

export function validateGraphFile(graphPath) {
  const abs = path.resolve(graphPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Graph file not found: ${abs}`);
  }
  const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
  return { file: abs, ...validateGraph(parsed) };
}
