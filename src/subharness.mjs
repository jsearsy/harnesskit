/**
 * HarnessKit v1.1 — Multi-Department Sub-Harness & Persistent Memory Write-Back Engine.
 *
 * Implements scoped company sub-harnesses (engineering, marketing, finance, compliance)
 * with isolated permissions, <2 KB ICM department context routers, human approval gates,
 * and append-only outcome-to-memory feedback loops (.harness/subharnesses/<dept>/memory.jsonl).
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectRepoStack } from './audit.mjs';

export const DEFAULT_DEPARTMENTS = ['engineering', 'marketing', 'finance', 'compliance'];
export const VALID_OUTCOMES = ['pass', 'fail', 'blocked'];
export const ICM_MAX_CONTEXT_BYTES = 2048;

const DEPARTMENT_TEMPLATES = {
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
    approvalGates: ['production-deploy', 'schema-migration', 'external-spend'],
    handoffTargets: ['compliance', 'marketing'],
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
    approvalGates: ['paid-ad-spend', 'public-launch-post', 'external-outreach-send'],
    handoffTargets: ['finance', 'engineering'],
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
    approvalGates: ['any-dollar-spend', 'pricing-change', 'vendor-contract-kyb'],
    handoffTargets: ['engineering', 'marketing'],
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
    approvalGates: ['policy-release', 'marketplace-submission', 'security-advisory'],
    handoffTargets: ['engineering', 'finance'],
  },
};

function normalizeDeptName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildDepartmentConfig(dept, stack) {
  const tpl = DEPARTMENT_TEMPLATES[dept] || {
    displayName: `${dept.charAt(0).toUpperCase() + dept.slice(1)} Sub-Harness`,
    role: `Scoped autonomous sub-harness for the ${dept} department.`,
    goals: [`Deliver verified ${dept} outcomes within isolated tool and file boundaries.`],
    allowedPaths: [`${dept}/**`, 'docs/**', 'reports/**'],
    deniedPaths: ['src/**', 'migrations/**', '.env*', 'budget_ledger.json'],
    deniedCommands: ['rm -rf *', 'git push --force*'],
    readOnlyOnCode: true,
    approvalGates: ['external-spend', 'public-release'],
    handoffTargets: ['engineering', 'compliance'],
  };

  return {
    schemaVersion: '1.1.0',
    department: dept,
    displayName: tpl.displayName,
    role: tpl.role,
    goals: tpl.goals,
    permissions: {
      allowedPaths: tpl.allowedPaths,
      deniedPaths: tpl.deniedPaths,
      deniedCommands: tpl.deniedCommands,
      readOnlyOnCode: Boolean(tpl.readOnlyOnCode),
    },
    approvalGates: tpl.approvalGates,
    verificationCommand: dept === 'engineering' ? stack.testCommand || 'npm test' : null,
    handoffTargets: tpl.handoffTargets,
    icmMaxBytes: ICM_MAX_CONTEXT_BYTES,
    memoryFile: `.harness/subharnesses/${dept}/memory.jsonl`,
  };
}

function buildDepartmentContextMd(cfg) {
  return `# ${cfg.displayName} (\`${cfg.department}\`)

> Scoped ICM context router (< 2 KB). Inherit root invariants from \`AGENTS.md\` without duplicating global prose.

## Mission & Goals
${cfg.goals.map((g) => `- ${g}`).join('\n')}

## Deterministic Boundaries (\`config.json\`)
- **Allowed Paths:** ${cfg.permissions.allowedPaths.map((p) => `\`${p}\``).join(', ')}
- **Denied Paths:** ${cfg.permissions.deniedPaths.map((p) => `\`${p}\``).join(', ')}
- **Read-Only on Prod Code:** \`${cfg.permissions.readOnlyOnCode}\`
- **Human Approval Gates:** ${cfg.approvalGates.map((g) => `\`${g}\``).join(', ')}
${cfg.verificationCommand ? `- **Verification Command:** \`${cfg.verificationCommand}\`\n` : ''}
## Continuous Memory Feedback Loop
- Before starting a task, read the last 10 entries in \`${cfg.memoryFile}\` to avoid repeating prior mistakes.
- After completing or failing a task, record the outcome via \`harnesskit subharness log --department ${cfg.department}\` (or MCP tool \`harness_log_outcome\`).
`;
}

export function scaffoldSubharnesses(repoDir, options = {}) {
  const root = path.resolve(repoDir || process.cwd());
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const rawDepts = Array.isArray(options.departments) && options.departments.length > 0
    ? options.departments
    : DEFAULT_DEPARTMENTS;

  const departments = [...new Set(rawDepts.map(normalizeDeptName).filter(Boolean))];
  if (departments.length === 0) {
    throw new Error('At least one valid department name is required.');
  }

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
    const cfg = buildDepartmentConfig(dept, stack);
    const contextMd = buildDepartmentContextMd(cfg);
    const base = `.harness/subharnesses/${dept}`;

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

    indexEntries.push({
      department: dept,
      displayName: cfg.displayName,
      configPath: `${base}/config.json`,
      contextPath: `${base}/CONTEXT.md`,
      memoryPath: `${base}/memory.jsonl`,
      readOnlyOnCode: cfg.permissions.readOnlyOnCode,
      handoffTargets: cfg.handoffTargets,
    });
  }

  writeFile(
    '.harness/subharnesses/index.json',
    JSON.stringify(
      {
        schemaVersion: '1.1.0',
        generatedBy: 'harnesskit@1.1.0',
        departments: indexEntries,
      },
      null,
      2
    ) + '\n'
  );

  return {
    repoDir: root,
    dryRun,
    departments,
    written,
    skipped,
  };
}

export function recordDepartmentOutcome(repoDir, entry) {
  const root = path.resolve(repoDir || process.cwd());
  const dept = normalizeDeptName(entry?.department);
  if (!dept) {
    throw new Error('department is required (e.g. engineering, marketing, finance, compliance).');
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

  fs.appendFileSync(memPath, JSON.stringify(record) + '\n', 'utf8');

  const lines = fs
    .readFileSync(memPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const records = lines.map((l) => JSON.parse(l));
  const passCount = records.filter((r) => r.outcome === 'pass').length;
  const passRate = records.length > 0 ? Math.round((passCount / records.length) * 100) : 0;

  return {
    recorded: record,
    memoryPath: `.harness/subharnesses/${dept}/memory.jsonl`,
    department: dept,
    totalOutcomes: records.length,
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

  if (!fs.existsSync(baseDir)) {
    return {
      repoDir: root,
      valid: false,
      score: 0,
      departmentCount: 0,
      departments: [],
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

  for (const dept of dirs) {
    const deptPath = path.join(baseDir, dept);
    const cfgPath = path.join(deptPath, 'config.json');
    const ctxPath = path.join(deptPath, 'CONTEXT.md');
    const memPath = path.join(deptPath, 'memory.jsonl');

    const deptReport = {
      department: dept,
      valid: true,
      contextBytes: 0,
      memoryEntries: 0,
      readOnlyOnCode: null,
      issues: [],
    };

    if (!fs.existsSync(cfgPath)) {
      deptReport.valid = false;
      deptReport.issues.push('Missing config.json');
      errors.push(`${dept}: missing config.json`);
    } else {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const deniedPaths = cfg?.permissions?.deniedPaths || [];
        const allowedPaths = cfg?.permissions?.allowedPaths || [];
        deptReport.readOnlyOnCode = Boolean(cfg?.permissions?.readOnlyOnCode);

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
    } else {
      const lines = fs
        .readFileSync(memPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      deptReport.memoryEntries = lines.length;
      for (let i = 0; i < lines.length; i++) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (!parsed.task || !VALID_OUTCOMES.includes(parsed.outcome)) {
            warnings.push(`${dept}: memory.jsonl line ${i + 1} missing required task/outcome fields`);
          }
        } catch {
          deptReport.valid = false;
          deptReport.issues.push(`Malformed JSONL at memory.jsonl line ${i + 1}`);
          errors.push(`${dept}: malformed JSONL at memory.jsonl line ${i + 1}`);
        }
      }
    }

    departments.push(deptReport);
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
    errors,
    warnings,
  };
}
