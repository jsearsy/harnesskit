/**
 * HarnessKit v1.2.2 — Multi-Department & C-Suite Sub-Harness, Native Sub-Agent Generator,
 * Explicit Human Gate & Persistent Memory Write-Back Engine.
 *
 * Implements scoped company sub-harnesses (default 5-department operational mode or
 * opt-in 6-department `--preset c-suite` adding `ceo`) with isolated permissions,
 * explicit non-delegable Human Gate boundaries, <2 KB ICM department context routers,
 * native Claude Code `.claude/agents/<dept>.md` definitions, Coordinator-mediated
 * `HANDOFF_WRITE_REQUEST` persistence for read-only / no-Bash agents, <1 KB coordinator
 * routing contract, and append-only outcome-to-memory feedback loops.
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectRepoStack } from './audit.mjs';

export const DEFAULT_DEPARTMENTS = ['engineering', 'product', 'marketing', 'finance', 'compliance'];
export const CSUITE_DEPARTMENTS = ['ceo', ...DEFAULT_DEPARTMENTS];
export const SUBHARNESS_PRESETS = {
  default: DEFAULT_DEPARTMENTS,
  'c-suite': CSUITE_DEPARTMENTS,
  'flywheel-org': CSUITE_DEPARTMENTS,
};
export const HUMAN_GATE_DEFAULTS = {
  owner: 'Human Operator / Board Chair',
  nonDelegable: [
    'spend-above-zero',
    'legal-tax-and-entity-filings',
    'kyb-and-payout-rails',
    'credentials-secrets-and-auth-gates',
    'irreversible-public-commitments',
  ],
};
export const VALID_OUTCOMES = ['pass', 'fail', 'blocked', 'warn'];
export const ICM_MAX_CONTEXT_BYTES = 2048;
export const COORDINATOR_MAX_BYTES = 1024;

export function summarizeDepartmentMemory(records, dept = '') {
  const summary = {
    assigned: 0,
    attempted: 0,
    blocked: 0,
    delivered: 0,
    failed: 0,
    warn: 0,
    independentlyVerified: 0,
  };
  if (!Array.isArray(records)) return summary;
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    if (!r.task || r.task === 'subharness-init') continue;
    const outcome = String(r.outcome || '').trim().toLowerCase();
    if (!VALID_OUTCOMES.includes(outcome)) continue;
    summary.assigned += 1;
    if (outcome === 'blocked') {
      summary.blocked += 1;
    } else if (outcome === 'pass') {
      summary.attempted += 1;
      summary.delivered += 1;
      const verifier = String(r.verifiedBy || r.reviewer || r.evaluator || '').trim();
      if (
        r.independentlyVerified === true ||
        (verifier && verifier !== r.agentId && verifier !== (r.department || dept)) ||
        Boolean(r.verificationEvidence)
      ) {
        summary.independentlyVerified += 1;
      }
    } else if (outcome === 'fail') {
      summary.attempted += 1;
      summary.failed += 1;
    } else if (outcome === 'warn') {
      summary.attempted += 1;
      summary.warn += 1;
    }
  }
  return summary;
}

const DEPARTMENT_TEMPLATES = {
  ceo: {
    displayName: 'Chief Executive Officer Sub-Harness',
    role: 'Audit cross-department bottlenecks, detect idle capacity, and package decision-ready Board Proposals for the Human Operator without modifying production code or spending money.',
    goals: [
      'Identify the #1 cross-department flywheel bottleneck and proactively draft 1-page Board Proposals under docs/executive/proposals/.',
      'Detect idle departments and propose high-ROI $0 sprints with cross-department sign-offs, kill criteria, and 3 decision options.',
    ],
    allowedPaths: ['docs/executive/**', '.harness/subharnesses/ceo/**'],
    deniedPaths: ['src/**', 'products/**', 'migrations/**', '.claude/**', '.env*', '**/secrets/**', 'budget_ledger.json', '**/billing/**'],
    deniedCommands: ['git commit*', 'git push*', 'rm -rf *', 'npm publish*', 'forge deploy*', 'stripe *', 'gcloud billing*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'NotebookEdit'],
    approvalGates: ['any-dollar-spend', 'strategic-pivot', 'new-product-greenlight', 'legal-kyb-filing', 'org-charter-change'],
    handoffTargets: ['product', 'finance', 'engineering', 'marketing', 'compliance'],
    routeTrigger: 'Strategy, Board Proposals, bottlenecks, idle depts',
  },
  engineering: {
    displayName: 'Engineering Sub-Harness',
    role: 'Build, test, and harden software increments behind deterministic verification loops.',
    goals: [
      'Ship deterministic, tested software features with zero security or license regressions.',
      'Enforce exit-code-2 verification loops before marking any task complete.',
    ],
    allowedPaths: ['src/**', 'products/**', 'test/**', 'scripts/**', 'docs/**'],
    deniedPaths: ['.env*', '**/secrets/**', 'budget_ledger.json', '**/billing/**'],
    deniedCommands: ['git push --force*', 'rm -rf *', 'curl * | sh'],
    readOnlyOnCode: false,
    tools: ['Read', 'Edit', 'Write', 'MultiEdit', 'Bash', 'Grep', 'Glob'],
    disallowedTools: ['NotebookEdit'],
    approvalGates: ['production-deploy', 'schema-migration', 'external-spend'],
    handoffTargets: ['product', 'compliance', 'marketing'],
    routeTrigger: 'Code, tests, CI, bug fixes, refactors',
  },
  product: {
    displayName: 'Product & Specification Sub-Harness',
    role: 'Author PRDs, prioritize roadmaps, and define acceptance criteria without modifying production code.',
    goals: [
      'Maintain crisp, verifiable PRDs and acceptance criteria for every shipping increment.',
      'Record product discovery and user-feedback outcomes back to memory after every release.',
    ],
    allowedPaths: ['docs/PRDs/**', '.harness/subharnesses/product/**'],
    deniedPaths: ['src/**', 'products/*/src/**', 'migrations/**', '.env*', 'budget_ledger.json', '.claude/**'],
    deniedCommands: ['git push --force*', 'rm -rf *', 'npm publish*', 'forge deploy*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'NotebookEdit'],
    approvalGates: ['pricing-change', 'major-scope-pivot', 'public-roadmap-release'],
    handoffTargets: ['engineering', 'marketing', 'compliance'],
    routeTrigger: 'PRDs, cold-start UX, roadmaps, specs',
  },
  marketing: {
    displayName: 'Marketing & GTM Sub-Harness',
    role: 'Execute marketplace SEO, technical launch content, and partner outreach without modifying production code.',
    goals: [
      'Drive qualified trials, marketplace rankings, and developer conversion with low maintenance.',
      'Record conversion and distribution outcomes back to memory after every campaign.',
    ],
    allowedPaths: ['docs/**', 'marketing/**', 'reports/**', 'README.md', 'LAUNCH_CHECKLIST.md'],
    deniedPaths: ['src/**', 'products/*/src/**', 'migrations/**', '.env*', 'budget_ledger.json', '.claude/**'],
    deniedCommands: ['git push --force*', 'rm -rf *', 'npm publish*', 'forge deploy*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'NotebookEdit'],
    approvalGates: ['paid-ad-spend', 'public-launch-post', 'external-outreach-send'],
    handoffTargets: ['product', 'finance', 'engineering'],
    routeTrigger: 'Listings, SEO/GEO, launch copy, GTM',
  },
  finance: {
    displayName: 'Finance & Capital Allocation Sub-Harness',
    role: 'Track spend ledgers, unit economics, burn ceilings, and revenue telemetry with strict spend gates.',
    goals: [
      'Protect R&D budget ceilings and prevent any unapproved external spend.',
      'Reconcile telemetry, marketplace revenue, and ROI kill criteria every week.',
    ],
    allowedPaths: ['budget_ledger.json', 'telemetry/**', 'reports/**', 'finance/**'],
    deniedPaths: ['src/**', 'products/*/src/**', 'migrations/**', '.env*', '**/*token*', '**/*key*'],
    deniedCommands: ['stripe *', 'gcloud billing*', 'rm -rf *', 'git push --force*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'NotebookEdit'],
    approvalGates: ['any-dollar-spend', 'pricing-change', 'vendor-contract-kyb'],
    handoffTargets: ['engineering', 'marketing'],
    routeTrigger: 'Ledgers, unit economics, pricing, telemetry',
  },
  compliance: {
    displayName: 'Compliance & Independent Evaluator Sub-Harness',
    role: 'Act as a read-only auditor enforcing SOC 2, ISO 42001, EU AI Act, OSS license drift, and zero-egress invariants.',
    goals: [
      'Verify zero-egress boundaries, secret hygiene, and policy sign-offs independently from generators.',
      'Log every audit failure to memory so owning departments fix the underlying harness layer.',
    ],
    allowedPaths: ['docs/**', 'audits/**', 'reports/**', 'PRIVACY.md', 'SECURITY.md', 'TERMS.md'],
    deniedPaths: ['src/**', 'products/*/src/**', 'migrations/**', '.env*', 'budget_ledger.json'],
    deniedCommands: ['rm -rf *', 'git push --force*', 'forge deploy*', 'npm publish*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'],
    approvalGates: ['policy-release', 'marketplace-submission', 'security-advisory'],
    handoffTargets: ['engineering', 'product', 'finance'],
    routeTrigger: 'Audits, privacy/license, release sign-off',
  },
};

function normalizeDeptName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function resolveHumanGate(override) {
  const src = override && typeof override === 'object' ? override : HUMAN_GATE_DEFAULTS;
  return {
    owner: String(src.owner || HUMAN_GATE_DEFAULTS.owner),
    nonDelegable:
      Array.isArray(src.nonDelegable) && src.nonDelegable.length > 0
        ? [...src.nonDelegable]
        : [...HUMAN_GATE_DEFAULTS.nonDelegable],
  };
}

function agentRequiresCoordinatorHandoff(cfg) {
  const tools = Array.isArray(cfg.permissions?.tools) ? cfg.permissions.tools : [];
  const disallowedTools = Array.isArray(cfg.permissions?.disallowedTools) ? cfg.permissions.disallowedTools : [];
  const isStrictReadOnly =
    (!tools.includes('Write') && !tools.includes('Edit') && !tools.includes('Bash')) ||
    (disallowedTools.includes('Write') && disallowedTools.includes('Bash'));
  const lacksBash = !tools.includes('Bash') || disallowedTools.includes('Bash');
  return isStrictReadOnly || lacksBash;
}

export function buildDepartmentConfig(dept, stack, options = {}) {
  const tpl = DEPARTMENT_TEMPLATES[dept] || {
    displayName: `${dept.charAt(0).toUpperCase() + dept.slice(1)} Sub-Harness`,
    role: `Scoped autonomous sub-harness for the ${dept} department.`,
    goals: [`Deliver verified ${dept} outcomes within isolated tool and file boundaries.`],
    allowedPaths: [`${dept}/**`, 'docs/**', 'reports/**'],
    deniedPaths: ['src/**', 'migrations/**', '.env*', 'budget_ledger.json'],
    deniedCommands: ['rm -rf *', 'git push --force*'],
    readOnlyOnCode: true,
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    disallowedTools: ['Bash', 'NotebookEdit'],
    approvalGates: ['external-spend', 'public-release'],
    handoffTargets: ['engineering', 'compliance'],
    routeTrigger: `Tasks scoped to the ${dept} department`,
  };

  return {
    schemaVersion: '1.3.0',
    department: dept,
    displayName: tpl.displayName,
    role: tpl.role,
    goals: tpl.goals,
    permissions: {
      allowedPaths: tpl.allowedPaths,
      deniedPaths: tpl.deniedPaths,
      deniedCommands: tpl.deniedCommands,
      readOnlyOnCode: Boolean(tpl.readOnlyOnCode),
      tools: tpl.tools,
      disallowedTools: tpl.disallowedTools,
    },
    approvalGates: tpl.approvalGates,
    humanGate: resolveHumanGate(options?.humanGate),
    verificationCommand: dept === 'engineering' ? stack.testCommand || 'npm test' : null,
    handoffTargets: tpl.handoffTargets,
    icmMaxBytes: ICM_MAX_CONTEXT_BYTES,
    memoryFile: `.harness/subharnesses/${dept}/memory.jsonl`,
    nativeAgentFile: `.claude/agents/${dept}.md`,
    routeTrigger: tpl.routeTrigger,
  };
}

export function buildDepartmentContextMd(cfg) {
  const humanGate = resolveHumanGate(cfg.humanGate);
  const useHandoff = agentRequiresCoordinatorHandoff(cfg);
  const writeBackLine = useHandoff
    ? `- Because Bash write-back is disabled, return a \`HANDOFF_WRITE_REQUEST\` JSON block in your final report so the Coordinator persists the outcome to \`${cfg.memoryFile}\`.`
    : `- After completing or failing a task, record the outcome via \`harnesskit subharness log --department ${cfg.department}\` (or MCP tool \`harness_log_outcome\`).`;

  return `# ${cfg.displayName} (\`${cfg.department}\`)

> Scoped ICM context router (< 2 KB). Inherit root invariants from \`AGENTS.md\` without duplicating global prose.

## Mission & Goals
${cfg.goals.map((g) => `- ${g}`).join('\n')}

## Deterministic Boundaries (\`config.json\`)
- **Allowed Paths:** ${cfg.permissions.allowedPaths.map((p) => `\`${p}\``).join(', ')}
- **Denied Paths:** ${cfg.permissions.deniedPaths.map((p) => `\`${p}\``).join(', ')}
- **Read-Only on Prod Code:** \`${cfg.permissions.readOnlyOnCode}\`
- **Human Approval Gates:** ${cfg.approvalGates.map((g) => `\`${g}\``).join(', ')}
- **Human Gate (${humanGate.owner}):** ${humanGate.nonDelegable.map((g) => `\`${g}\``).join(', ')}
${cfg.verificationCommand ? `- **Verification Command:** \`${cfg.verificationCommand}\`\n` : ''}
## Continuous Memory Feedback Loop
- Before starting a task, read the last 10 entries in \`${cfg.memoryFile}\` to avoid repeating prior mistakes.
${writeBackLine}
`;
}

export function buildNativeAgentMd(cfg) {
  const tools = Array.isArray(cfg.permissions?.tools) && cfg.permissions.tools.length
    ? cfg.permissions.tools
    : cfg.permissions?.readOnlyOnCode
      ? ['Read', 'Grep', 'Glob']
      : ['Read', 'Edit', 'Write', 'MultiEdit', 'Bash', 'Grep', 'Glob'];

  const disallowedTools = Array.isArray(cfg.permissions?.disallowedTools) && cfg.permissions.disallowedTools.length
    ? cfg.permissions.disallowedTools
    : cfg.permissions?.readOnlyOnCode
      ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']
      : ['NotebookEdit'];

  const humanGate = resolveHumanGate(cfg.humanGate);
  const isStrictReadOnly =
    (!tools.includes('Write') && !tools.includes('Edit') && !tools.includes('Bash')) ||
    (disallowedTools.includes('Write') && disallowedTools.includes('Bash'));
  const lacksBash = !tools.includes('Bash') || disallowedTools.includes('Bash');
  const requiresCoordinatorHandoff = isStrictReadOnly || lacksBash;

  const writeBackSection = requiresCoordinatorHandoff
    ? `## Coordinator Persistence Handoff
This sub-agent does not execute Bash CLI commands directly. Return a structured \`HANDOFF_WRITE_REQUEST\` JSON object in your final report so the Coordinator validates and appends it to \`${cfg.memoryFile}\`:

\`\`\`json
{
  "type": "HANDOFF_WRITE_REQUEST",
  "department": "${cfg.department}",
  "agentId": "${cfg.department}",
  "memoryEntry": {
    "task": "<short task title>",
    "outcome": "pass",
    "metricDelta": "<quantified delta>",
    "lesson": "<key takeaway>",
    "nextRule": "<guardrail for future runs>"
  }
}
\`\`\`
`
    : `## Mandatory Write-Back
When finished, append a structured outcome entry to \`${cfg.memoryFile}\` via \`harnesskit subharness log --department ${cfg.department} --task "<task>" --outcome <pass|fail|blocked> --agent-id ${cfg.department}\` and return a concise verified summary to the coordinator.
`;

  return `---
name: ${cfg.department}
description: ${cfg.role}
tools: ${tools.join(', ')}
disallowedTools: ${disallowedTools.join(', ')}
model: inherit
---

# ${cfg.displayName}

You are the isolated **${cfg.department}** sub-agent. Before starting work:
1. Read \`.harness/subharnesses/${cfg.department}/CONTEXT.md\` and \`.harness/subharnesses/${cfg.department}/config.json\`.
2. Read the last 10 lines of \`${cfg.memoryFile}\` to avoid repeating past mistakes.

## Strict Boundaries
- **Allowed Paths:** ${cfg.permissions.allowedPaths.map((p) => `\`${p}\``).join(', ')}
- **Denied Paths:** ${cfg.permissions.deniedPaths.map((p) => `\`${p}\``).join(', ')}
- **Read-Only on Prod Code:** \`${cfg.permissions.readOnlyOnCode}\`
- **Human Approval Gates:** ${cfg.approvalGates.map((g) => `\`${g}\``).join(', ')}
- **Non-Delegable Human Gate (${humanGate.owner}):** ${humanGate.nonDelegable.map((g) => `\`${g}\``).join(', ')} — NEVER execute these actions; escalate to the human operator.
${cfg.verificationCommand ? `- **Verification Command:** Run \`${cfg.verificationCommand}\` before reporting completion.\n` : ''}
${writeBackSection}`;
}

export function buildCoordinatorContractMd(departmentsMeta) {
  const rows = departmentsMeta
    .map((d) => `| \`${d.department}\` | ${d.routeTrigger} | \`${d.agentPath}\` |`)
    .join('\n');

  return `# Coordinator Routing Contract

> < 1 KB router: delegate specialist work to native sub-agents; escalate Human Gate items.

| Dept | Trigger | Agent |
| :--- | :--- | :--- |
${rows}

## Rules
1. Delegate via \`.claude/agents/<dept>.md\`; never edit specialist paths inline.
2. Log real outcomes (\`task !== "subharness-init"\`) to \`memory.jsonl\`; persist \`HANDOFF_WRITE_REQUEST\` for read-only agents.
3. Escalate \`humanGate\` (spend \`> $0\`, legal/KYB, secrets); route proposals via \`ceo\`.
`;
}

export function buildProposalTemplateMd() {
  return `# Board Proposal: <Short Decision Title>

> 1-page proactive executive proposal drafted by the \`ceo\` sub-harness for the Human Operator / Board Chair.

## 1. Executive Verdict
- **Recommendation:** <Approve Option A | Defer | Kill>
- **Urgency & Horizon:** <Immediate | 7-day | 30-day>
- **Status:** \`PROPOSED\` (awaiting Human Gate decision)

## 2. Primary Cross-Department Bottleneck
- **Observed Bottleneck:** <Evidence-backed constraint slowing delivery, distribution, or reliability>
- **Idle-Department Capacity:** <Which sub-harnesses have <= 1 executed task and can execute $0 work immediately>

## 3. Cross-Department Sign-Offs
| Department | Verdict | Key Constraint / Sign-Off Note |
| :--- | :--- | :--- |
| \`product\` | Pending | Scope, cold-start UX, and acceptance criteria |
| \`finance\` | Pending | Unit economics, burn ceiling, and zero-spend vs. paid ask |
| \`engineering\` | Pending | Technical feasibility, blast radius, and verification gate |
| \`marketing\` | Pending | Distribution channel, listing hygiene, and launch readiness |
| \`compliance\` | Pending | Privacy, security, OSS license, and zero-egress sign-off |

## 4. $0 Sprint Scope vs. Human-Gate Ask
- **Delegable $0 Sprint Work:** <Exact artifacts agents can execute immediately with zero spend>
- **Non-Delegable Human Gate Ask:** <Explicitly list any spend > $0, legal/tax/KYB filing, secret/auth gate, or irreversible public commitment — or state "None ($0)">

## 5. 14-Day & 30-Day Kill Criteria
- **14-Day Checkpoint:** <Concrete leading metric required to continue>
- **30-Day Kill Trigger:** <Objective threshold that pauses or pivots the initiative>

## 6. Three Decision Options
1. **Option A (Recommended):** <High-leverage default path>
2. **Option B (Lean / $0 Only):** <Minimum viable zero-spend alternative>
3. **Option C (Defer / Kill):** <Hold current baseline and reallocate capacity>

---

## Change Decision Record (CDR)
- **CDR ID:** \`CDR-YYYY-NNN\`
- **Decision:** \`PENDING | APPROVED | REVISED | REJECTED\`
- **Decided By:** Human Operator / Board Chair
- **Reversibility:** \`Reversible | One-Way Door\`
- **Next Review Date:** \`YYYY-MM-DD\`
`;
}

export function scaffoldSubharnesses(repoDir, options = {}) {
  const root = path.resolve(repoDir || process.cwd());
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const presetKey = options.preset ? String(options.preset).trim().toLowerCase() : null;
  if (presetKey && !Object.prototype.hasOwnProperty.call(SUBHARNESS_PRESETS, presetKey)) {
    throw new Error(
      `Invalid preset "${options.preset}". Must be one of: ${Object.keys(SUBHARNESS_PRESETS).join(', ')}`
    );
  }

  const rawDepts = Array.isArray(options.departments) && options.departments.length > 0
    ? options.departments
    : presetKey
      ? SUBHARNESS_PRESETS[presetKey]
      : DEFAULT_DEPARTMENTS;

  const departments = [...new Set(rawDepts.map(normalizeDeptName).filter(Boolean))];
  if (departments.length === 0) {
    throw new Error('At least one valid department name is required.');
  }

  const humanGate = resolveHumanGate(options.humanGate);
  const stack = detectRepoStack(root);
  const written = [];
  const skipped = [];

  const writeFile = (relPath, content) => {
    const full = path.join(root, relPath);
    if (!force && fs.existsSync(full)) {
      skipped.push(relPath);
      return;
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
    }
    written.push(relPath);
  };

  const indexEntries = [];

  for (const dept of departments) {
    const cfg = buildDepartmentConfig(dept, stack, { humanGate });
    const contextMd = buildDepartmentContextMd(cfg);
    const agentMd = buildNativeAgentMd(cfg);
    const base = `.harness/subharnesses/${dept}`;
    const agentPath = `.claude/agents/${dept}.md`;

    writeFile(`${base}/config.json`, JSON.stringify(cfg, null, 2) + '\n');
    writeFile(`${base}/CONTEXT.md`, contextMd);
    writeFile(
      `${base}/memory.jsonl`,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        department: dept,
        task: 'subharness-init',
        outcome: 'pass',
        metricDelta: 'initialized',
        lesson: `Initialized isolated ${dept} sub-harness with deterministic boundaries and <2 KB ICM router.`,
        nextRule: 'Log every meaningful task outcome here to compound department context.',
      }) + '\n'
    );
    writeFile(agentPath, agentMd);

    indexEntries.push({
      department: dept,
      displayName: cfg.displayName,
      configPath: `${base}/config.json`,
      contextPath: `${base}/CONTEXT.md`,
      memoryPath: `${base}/memory.jsonl`,
      agentPath,
      readOnlyOnCode: cfg.permissions.readOnlyOnCode,
      handoffTargets: cfg.handoffTargets,
      routeTrigger: cfg.routeTrigger,
    });
  }

  if (departments.includes('ceo')) {
    writeFile('docs/executive/PROPOSAL_TEMPLATE.md', buildProposalTemplateMd());
  }

  writeFile('.harness/coordinator-contract.md', buildCoordinatorContractMd(indexEntries));

  writeFile(
    '.harness/subharnesses/index.json',
    JSON.stringify(
      {
        schemaVersion: '1.3.0',
        generatedBy: 'harnesskit@1.3.0',
        preset: presetKey || (departments.includes('ceo') ? 'c-suite' : 'default'),
        coordinatorContractPath: '.harness/coordinator-contract.md',
        humanGate,
        departments: indexEntries.map(({ routeTrigger: _rt, ...rest }) => rest),
      },
      null,
      2
    ) + '\n'
  );

  return {
    repoDir: root,
    dryRun,
    preset: presetKey || (departments.includes('ceo') ? 'c-suite' : 'default'),
    humanGate,
    departments,
    written,
    skipped,
  };
}

export function recordDepartmentOutcome(repoDir, entry) {
  const root = path.resolve(repoDir || process.cwd());
  const dept = normalizeDeptName(entry?.department);
  if (!dept) {
    throw new Error('department is required (e.g. ceo, engineering, product, marketing, finance, compliance).');
  }
  const outcome = String(entry?.outcome || '').trim().toLowerCase();
  if (!VALID_OUTCOMES.includes(outcome)) {
    throw new Error(`Invalid outcome "${entry?.outcome}". Must be one of: ${VALID_OUTCOMES.join(', ')}`);
  }
  const task = String(entry?.task || '').trim();
  if (!task) {
    throw new Error('task description is required.');
  }

  const deptDir = path.join(root, '.harness', 'subharnesses', dept);
  const memPath = path.join(deptDir, 'memory.jsonl');
  fs.mkdirSync(deptDir, { recursive: true });

  const record = {
    timestamp: new Date().toISOString(),
    department: dept,
    task,
    outcome,
    metricDelta: String(entry?.metricDelta || '').trim(),
    lesson: String(entry?.lesson || '').trim(),
    nextRule: String(entry?.nextRule || '').trim(),
  };

  const agentId = String(entry?.agentId || '').trim();
  const delegatedBy = String(entry?.delegatedBy || '').trim();
  const verifiedBy = String(entry?.verifiedBy || entry?.reviewer || '').trim();
  const verificationEvidence = String(entry?.verificationEvidence || '').trim();
  if (agentId) record.agentId = agentId;
  if (delegatedBy) record.delegatedBy = delegatedBy;
  if (verifiedBy) record.verifiedBy = verifiedBy;
  if (verificationEvidence) record.verificationEvidence = verificationEvidence;
  if (entry?.independentlyVerified === true) record.independentlyVerified = true;

  fs.appendFileSync(memPath, JSON.stringify(record) + '\n', 'utf8');

  const lines = fs
    .readFileSync(memPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const records = lines.map((l) => JSON.parse(l));
  const summary = summarizeDepartmentMemory(records, dept);
  const passCount = records.filter((r) => r.outcome === 'pass').length;
  const passRate = records.length > 0 ? Math.round((passCount / records.length) * 100) : 0;

  return {
    recorded: record,
    memoryPath: `.harness/subharnesses/${dept}/memory.jsonl`,
    department: dept,
    totalOutcomes: records.length,
    executedTasks: summary.delivered,
    ...summary,
    executionSummary: summary,
    passRatePct: passRate,
    recentLessons: records
      .slice(-5)
      .map((r) => r.lesson)
      .filter(Boolean),
  };
}

export function validateSubharnesses(repoDir) {
  const root = path.resolve(repoDir || process.cwd());
  const baseDir = path.join(root, '.harness', 'subharnesses');
  const errors = [];
  const warnings = [];
  const departments = [];
  const emptyTotals = {
    assigned: 0,
    attempted: 0,
    blocked: 0,
    delivered: 0,
    failed: 0,
    warn: 0,
    independentlyVerified: 0,
  };

  if (!fs.existsSync(baseDir)) {
    return {
      repoDir: root,
      valid: false,
      score: 0,
      departmentCount: 0,
      departments: [],
      checks: {
        L7_NATIVE_AGENTS_PRESENT: { passed: false, missingAgents: [] },
        L7_RUNTIME_DELEGATION_EVIDENCE: {
          passed: false,
          paperOnlyDepartments: [],
          totalExecutedTasks: 0,
          totals: emptyTotals,
        },
        L7_HUMAN_GATE_DEFINED: { passed: false, owner: null, nonDelegableCount: 0 },
        L7_READONLY_HANDOFF_SAFE: { passed: true, checkedDepartments: [], deadlockedDepartments: [] },
        L7_IDLE_DEPARTMENT_WARNING: { passed: true, idleDepartments: [], maxSiblingExecutedTasks: 0 },
      },
      errors: ['Missing .harness/subharnesses/ directory. Run `harnesskit subharness init` to scaffold.'],
      warnings: [],
    };
  }

  const dirs = fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  if (dirs.length === 0) {
    errors.push('No department sub-harness folders found inside .harness/subharnesses/.');
  }

  let humanGateConfig = null;
  const indexPath = path.join(baseDir, 'index.json');
  if (fs.existsSync(indexPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (Array.isArray(idx?.humanGate?.nonDelegable) && idx.humanGate.nonDelegable.length > 0) {
        humanGateConfig = idx.humanGate;
      }
    } catch {
      // Malformed index.json ignored for humanGate fallback
    }
  }

  const missingAgents = [];
  const paperOnlyDepartments = [];
  const checkedReadOnlyDepts = [];
  const deadlockedDepartments = [];
  const totals = { ...emptyTotals };

  for (const dept of dirs) {
    const deptPath = path.join(baseDir, dept);
    const cfgPath = path.join(deptPath, 'config.json');
    const ctxPath = path.join(deptPath, 'CONTEXT.md');
    const memPath = path.join(deptPath, 'memory.jsonl');
    const agentPath = path.join(root, '.claude', 'agents', `${dept}.md`);

    const deptReport = {
      department: dept,
      valid: true,
      contextBytes: 0,
      memoryEntries: 0,
      executedTasks: 0,
      assigned: 0,
      attempted: 0,
      blocked: 0,
      delivered: 0,
      failed: 0,
      warn: 0,
      independentlyVerified: 0,
      executionSummary: { ...emptyTotals },
      hasNativeAgent: fs.existsSync(agentPath),
      hasRuntimeDelegationEvidence: false,
      readOnlyOnCode: null,
      issues: [],
    };

    if (!deptReport.hasNativeAgent) {
      deptReport.valid = false;
      deptReport.issues.push(`Missing native Claude Code sub-agent at .claude/agents/${dept}.md`);
      errors.push(`${dept}: missing native Claude Code sub-agent (.claude/agents/${dept}.md)`);
      missingAgents.push(dept);
    }

    if (!fs.existsSync(cfgPath)) {
      deptReport.valid = false;
      deptReport.issues.push('Missing config.json');
      errors.push(`${dept}: missing config.json`);
    } else {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const deniedPaths = cfg?.permissions?.deniedPaths || [];
        const allowedPaths = cfg?.permissions?.allowedPaths || [];
        const tools = Array.isArray(cfg?.permissions?.tools) ? cfg.permissions.tools : [];
        const disallowedTools = Array.isArray(cfg?.permissions?.disallowedTools) ? cfg.permissions.disallowedTools : [];
        deptReport.readOnlyOnCode = Boolean(cfg?.permissions?.readOnlyOnCode);

        if (!humanGateConfig && Array.isArray(cfg?.humanGate?.nonDelegable) && cfg.humanGate.nonDelegable.length > 0) {
          humanGateConfig = cfg.humanGate;
        }

        if (!deniedPaths.some((p) => p.includes('.env'))) {
          deptReport.valid = false;
          deptReport.issues.push('permissions.deniedPaths does not block .env*');
          errors.push(`${dept}: permissions.deniedPaths must block .env*`);
        }
        if (dept !== 'engineering' && allowedPaths.some((p) => p === 'src/**' || p === 'migrations/**')) {
          deptReport.valid = false;
          deptReport.issues.push('Non-engineering sub-harness grants write access to src/** or migrations/**');
          errors.push(`${dept}: non-engineering sub-harness must not allow write access to src/** or migrations/**`);
        }
        if (!Array.isArray(cfg.approvalGates) || cfg.approvalGates.length === 0) {
          warnings.push(`${dept}: no approvalGates defined in config.json`);
        }

        const isStrictReadOnly =
          (disallowedTools.includes('Write') && disallowedTools.includes('Bash')) ||
          (tools.length > 0 && !tools.includes('Write') && !tools.includes('Edit') && !tools.includes('Bash'));
        if (isStrictReadOnly && deptReport.hasNativeAgent) {
          checkedReadOnlyDepts.push(dept);
          const agentContent = fs.readFileSync(agentPath, 'utf8');
          const hasHandoff = agentContent.includes('HANDOFF_WRITE_REQUEST');
          const instructsBashCli = /harnesskit\s+subharness\s+log/.test(agentContent);
          if (!hasHandoff || instructsBashCli) {
            deadlockedDepartments.push(dept);
            warnings.push(
              `${dept}: Read-only persistence deadlock in .claude/agents/${dept}.md (must use HANDOFF_WRITE_REQUEST instead of Bash CLI write-back)`
            );
          }
        }
      } catch (err) {
        deptReport.valid = false;
        deptReport.issues.push(`Invalid JSON in config.json: ${err.message}`);
        errors.push(`${dept}: invalid config.json (${err.message})`);
      }
    }

    if (!fs.existsSync(ctxPath)) {
      deptReport.valid = false;
      deptReport.issues.push('Missing CONTEXT.md');
      errors.push(`${dept}: missing CONTEXT.md`);
    } else {
      const bytes = Buffer.byteLength(fs.readFileSync(ctxPath, 'utf8'), 'utf8');
      deptReport.contextBytes = bytes;
      if (bytes > ICM_MAX_CONTEXT_BYTES) {
        warnings.push(`${dept}: CONTEXT.md is ${bytes} bytes (exceeds ${ICM_MAX_CONTEXT_BYTES} byte ICM router ceiling)`);
      }
    }

    if (!fs.existsSync(memPath)) {
      deptReport.valid = false;
      deptReport.issues.push('Missing memory.jsonl feedback log');
      errors.push(`${dept}: missing memory.jsonl`);
      paperOnlyDepartments.push(dept);
    } else {
      const lines = fs
        .readFileSync(memPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      deptReport.memoryEntries = lines.length;
      const parsedRecords = [];
      for (let i = 0; i < lines.length; i++) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (!parsed.task || !VALID_OUTCOMES.includes(String(parsed.outcome || '').trim().toLowerCase())) {
            warnings.push(`${dept}: memory.jsonl line ${i + 1} missing required task/outcome fields`);
          } else {
            parsedRecords.push(parsed);
          }
        } catch {
          deptReport.valid = false;
          deptReport.issues.push(`Malformed JSONL at memory.jsonl line ${i + 1}`);
          errors.push(`${dept}: malformed JSONL at memory.jsonl line ${i + 1}`);
        }
      }
      const summary = summarizeDepartmentMemory(parsedRecords, dept);
      deptReport.assigned = summary.assigned;
      deptReport.attempted = summary.attempted;
      deptReport.blocked = summary.blocked;
      deptReport.delivered = summary.delivered;
      deptReport.failed = summary.failed;
      deptReport.warn = summary.warn;
      deptReport.independentlyVerified = summary.independentlyVerified;
      deptReport.executionSummary = summary;
      // Honest accounting: executedTasks & delegation evidence ONLY count delivered (outcome === "pass") tasks
      deptReport.executedTasks = summary.delivered;
      deptReport.hasRuntimeDelegationEvidence = summary.delivered > 0;

      for (const k of Object.keys(totals)) {
        totals[k] += summary[k];
      }

      if (summary.delivered === 0) {
        paperOnlyDepartments.push(dept);
        const msg =
          summary.assigned === 0
            ? `${dept}: Paper-only sub-harness (0 delivered tasks since init)`
            : `${dept}: Paper-only / undelivered sub-harness (0 delivered tasks; ${summary.blocked} blocked, ${summary.failed} failed, ${summary.warn} warn)`;
        warnings.push(msg);
      }
    }

    departments.push(deptReport);
  }

  const humanGateDefined = Boolean(humanGateConfig && humanGateConfig.nonDelegable.length > 0);
  if (!humanGateDefined && dirs.length > 0) {
    warnings.push('L7_HUMAN_GATE_DEFINED: No explicit humanGate.nonDelegable boundary declared in .harness/subharnesses/index.json or config.json.');
  }

  const maxSiblingExecutedTasks = departments.reduce((max, d) => Math.max(max, d.delivered), 0);
  const idleDepartments =
    maxSiblingExecutedTasks >= 3
      ? departments.filter((d) => d.delivered <= 1).map((d) => d.department)
      : [];
  if (idleDepartments.length > 0) {
    warnings.push(
      `L7_IDLE_DEPARTMENT_WARNING: Idle department(s) [${idleDepartments.join(', ')}] have <= 1 delivered task while sibling departments have ${maxSiblingExecutedTasks} delivered tasks.`
    );
  }

  const validCount = departments.filter((d) => d.valid).length;
  const baseScore = dirs.length > 0 ? Math.round((validCount / dirs.length) * 100) : 0;
  const penalty = Math.min(20, warnings.length * 5);
  const score = Math.max(0, errors.length === 0 ? baseScore - penalty : Math.min(60, baseScore));

  return {
    repoDir: root,
    valid: errors.length === 0 && dirs.length > 0,
    score,
    departmentCount: dirs.length,
    departments,
    checks: {
      L7_NATIVE_AGENTS_PRESENT: {
        passed: missingAgents.length === 0 && dirs.length > 0,
        missingAgents,
      },
      L7_RUNTIME_DELEGATION_EVIDENCE: {
        passed: paperOnlyDepartments.length === 0 && dirs.length > 0,
        paperOnlyDepartments,
        totalExecutedTasks: totals.delivered,
        totals,
      },
      L7_HUMAN_GATE_DEFINED: {
        passed: humanGateDefined,
        owner: humanGateConfig?.owner || null,
        nonDelegableCount: humanGateConfig?.nonDelegable?.length || 0,
      },
      L7_READONLY_HANDOFF_SAFE: {
        passed: deadlockedDepartments.length === 0,
        checkedDepartments: checkedReadOnlyDepts,
        deadlockedDepartments,
      },
      L7_IDLE_DEPARTMENT_WARNING: {
        passed: idleDepartments.length === 0,
        idleDepartments,
        maxSiblingExecutedTasks,
      },
    },
    errors,
    warnings,
  };
}

