/**
 * HarnessKit — Deterministic Council Document Linter (`harnesskit council-lint <dir>`).
 *
 * Solves Wave 3B's cross-memo drift catch in <1s with $0 token burn:
 *   1. Forbidden pre-approval / regulatory overclaims (hard error; supports optional
 *      `.harness/claims-blocklist.json` override).
 *   2. Private-vs-Public leak check (`--public` mode flagging internal financials,
 *      private repo names, Jira keys, personal Gmail, and Tier-3/secret patterns).
 *   3. Stale statute / deprecated rail warnings (e.g., `SB 24-205` without `repealed`,
 *      `Lemon Squeezy` without `shutdown`/`Mar 31`, `FCC 1-to-1` without `vacated`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { detectSecretViolations } from './timeline.mjs';

export const BLOCKLIST_REL_PATH = '.harness/claims-blocklist.json';

const DEFAULT_CLAIM_NEGATION_REGEX =
  /(?:\bnot\s+(?:yet\s+)?(?:SOC\s*2|ISO\s*42001)\b|\b(?:never|do\s+not|don't|must\s+not|cannot|avoid|banned|forbidden|prohibited|myth|false\s+claim|overclaim|red[- ]line|disclaimed)\b)/i;

export const DEFAULT_FORBIDDEN_CLAIMS = [
  {
    id: 'FORBIDDEN_SOC2_CERTIFIED',
    regex: /\bSOC\s*2\s+Certified\b/i,
    allowContext: DEFAULT_CLAIM_NEGATION_REGEX,
    severity: 'error',
    message:
      'Unqualified "SOC 2 Certified" claim is forbidden prior to formal Type II attestation (use "SOC 2 aligned" or "evidence-ready").',
  },
  {
    id: 'FORBIDDEN_ISO42001_CERTIFIED',
    regex: /\bISO\s*42001\s+Certified\b/i,
    allowContext: DEFAULT_CLAIM_NEGATION_REGEX,
    severity: 'error',
    message:
      'Unqualified "ISO 42001 Certified" claim is forbidden without accredited third-party certification.',
  },
  {
    id: 'FORBIDDEN_GUARANTEES_7216',
    regex: /\bGuarantees?\s+(?:IRS\s+|IRC\s+)?§?\s*7216\b/i,
    allowContext: DEFAULT_CLAIM_NEGATION_REGEX,
    severity: 'error',
    message:
      'Unqualified "Guarantees §7216" legal compliance claim is forbidden (software supports workflow controls; cannot guarantee legal compliance).',
  },
  {
    id: 'FORBIDDEN_ZERO_IDENTIFIERS_EXPOSED',
    regex: /\b0\s+Identifiers\s+Exposed\b/i,
    allowContext: DEFAULT_CLAIM_NEGATION_REGEX,
    severity: 'error',
    message:
      'Absolute "0 Identifiers Exposed" overclaim is forbidden (use bounded/verifiable architectural claims).',
  },
  {
    id: 'FORBIDDEN_IRS_BANS_CLOUD_AI',
    regex: /\bIRS\s+bans\s+all\s+cloud\s+AI\b/i,
    allowContext: DEFAULT_CLAIM_NEGATION_REGEX,
    severity: 'error',
    message:
      'Factually false "IRS bans all cloud AI" overclaim is forbidden (IRS OPR 2026-19 mandates §7216 consent & reasonable safeguards, not a blanket ban).',
  },
];

export const DEFAULT_STALE_STATUTES = [
  {
    id: 'STALE_STATUTE_SB24_205',
    regex: /\bSB\s*24-205\b/i,
    requiredContext: /\brepeal(?:ed|s|ing)?\b/i,
    severity: 'warn',
    message:
      'Deprecated Colorado AI Act "SB 24-205" cited without "repealed" context (repealed May 14, 2026 by SB 26-189).',
  },
  {
    id: 'STALE_RAIL_LEMON_SQUEEZY',
    regex: /\bLemon\s+Squeezy\b/i,
    requiredContext:
      /(?:\bshut(?:ting)?\s*down\b|\bshutdown\b|\bshuts\s+down\b|\bmar(?:ch)?\.?\s*31\b|\bsunset(?:ting)?\b|\bdead\b|\bobsolete\b)/i,
    severity: 'warn',
    message:
      'Deprecated payment rail "Lemon Squeezy" cited without "shutdown" or "Mar 31" context (all processing terminates Mar 31, 2027).',
  },
  {
    id: 'STALE_STATUTE_FCC_1TO1',
    regex: /(?:\bFCC\s+(?:1-to-1|one-to-one)\b|\b(?:1-to-1|one-to-one)\s+(?:TCPA\s+)?consent\b)/i,
    requiredContext: /\bvacated\b/i,
    severity: 'warn',
    message:
      'Vacated "FCC 1-to-1" consent rule cited without "vacated" context (vacated Jan 24, 2025 in IMC v. FCC).',
  },
];

export const DEFAULT_PUBLIC_LEAKS = [
  {
    id: 'PUBLIC_LEAK_PERSONAL_GMAIL',
    regex: /\b[A-Za-z0-9._%+-]+@gmail\.com\b/i,
    severity: 'error',
    message: 'Personal Gmail address leaked in --public document.',
  },
  {
    id: 'PUBLIC_LEAK_TIER3_LOCAL',
    regex: /operator\.local\.json/i,
    severity: 'error',
    message: 'Private Tier-3 local preferences file ("operator.local.json") leaked in --public document.',
  },
  {
    id: 'PUBLIC_LEAK_PRIVATE_KEY',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
    severity: 'error',
    message: 'Private cryptographic key material leaked in --public document.',
  },
  {
    id: 'PUBLIC_LEAK_SECRET_TOKEN',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_live_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/,
    severity: 'error',
    message: 'Raw API token or cloud credential leaked in --public document.',
  },
];

function escapeRegexLiteral(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileRule(entry, fallbackCategory, idx) {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed) return null;
    return {
      id: `CUSTOM_${fallbackCategory}_${idx + 1}`,
      regex: new RegExp(escapeRegexLiteral(trimmed), 'i'),
      allowContext: fallbackCategory === 'CLAIM' ? DEFAULT_CLAIM_NEGATION_REGEX : null,
      requiredContext: null,
      severity: fallbackCategory === 'STATUTE' ? 'warn' : 'error',
      message: `Matched custom blocklist rule "${trimmed}"`,
    };
  }

  if (!entry || typeof entry !== 'object') return null;
  const pattern = entry.pattern || entry.regex;
  if (typeof pattern !== 'string' || !pattern.trim()) {
    throw new Error(`Invalid blocklist rule at index ${idx}: missing string "pattern".`);
  }

  const flags = typeof entry.flags === 'string' ? entry.flags : 'i';
  const severity = entry.severity === 'warn' ? 'warn' : 'error';

  let compiledRegex;
  try {
    compiledRegex = entry.literal
      ? new RegExp(escapeRegexLiteral(pattern), flags)
      : new RegExp(pattern, flags);
  } catch (err) {
    throw new Error(`Invalid regex in blocklist rule "${entry.id || idx}": ${err.message}`);
  }

  let allowContext = null;
  if (typeof entry.allowContext === 'string' && entry.allowContext.trim()) {
    allowContext = new RegExp(entry.allowContext, 'i');
  } else if (entry.allowContext === undefined && fallbackCategory === 'CLAIM') {
    allowContext = DEFAULT_CLAIM_NEGATION_REGEX;
  }

  let requiredContext = null;
  if (typeof entry.requiredContext === 'string' && entry.requiredContext.trim()) {
    requiredContext = new RegExp(entry.requiredContext, 'i');
  }

  return {
    id: String(entry.id || `CUSTOM_${fallbackCategory}_${idx + 1}`).trim(),
    regex: compiledRegex,
    allowContext,
    requiredContext,
    severity,
    message: String(entry.message || `Matched custom blocklist rule "${entry.id || pattern}"`).trim(),
  };
}

function mergeRules(defaults, customList, mode) {
  if (!Array.isArray(customList) || customList.length === 0) {
    return [...defaults];
  }
  if (mode === 'replace') {
    return [...customList];
  }
  const byId = new Map();
  for (const r of defaults) byId.set(r.id, r);
  for (const r of customList) byId.set(r.id, r);
  return Array.from(byId.values());
}

/**
 * Resolves `.harness/claims-blocklist.json` either from an explicit override path
 * or by walking upward from `targetDir` until hitting a `.harness/claims-blocklist.json`
 * (stopping at `.git` root or filesystem root).
 */
export function discoverClaimsBlocklist(targetPath, explicitPath = null) {
  if (explicitPath) {
    const abs = path.resolve(explicitPath);
    if (!fs.existsSync(abs)) {
      throw new Error(`Blocklist file not found: ${abs}`);
    }
    return abs;
  }

  const stat = fs.statSync(targetPath);
  let cur = stat.isDirectory() ? targetPath : path.dirname(targetPath);

  while (true) {
    const candidate = path.join(cur, BLOCKLIST_REL_PATH);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
    // Stop walking once we pass a git repo boundary
    if (fs.existsSync(path.join(cur, '.git'))) {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export function loadLintRuleSet(targetPath, explicitBlocklistPath = null) {
  const blocklistPath = discoverClaimsBlocklist(targetPath, explicitBlocklistPath);
  if (!blocklistPath) {
    return {
      blocklistPath: null,
      forbiddenClaims: [...DEFAULT_FORBIDDEN_CLAIMS],
      staleStatutes: [...DEFAULT_STALE_STATUTES],
      publicLeaks: [...DEFAULT_PUBLIC_LEAKS],
    };
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(blocklistPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse ${blocklistPath}: ${err.message}`);
  }

  const mode = raw.mode === 'replace' ? 'replace' : 'merge';
  const rawClaims = Array.isArray(raw.forbiddenClaims)
    ? raw.forbiddenClaims
    : Array.isArray(raw.claims)
      ? raw.claims
      : Array.isArray(raw.rules)
        ? raw.rules
        : [];
  const rawStatutes = Array.isArray(raw.staleStatutes) ? raw.staleStatutes : [];
  const rawPublicLeaks = Array.isArray(raw.publicLeaks) ? raw.publicLeaks : [];

  const compiledClaims = rawClaims
    .map((r, i) => compileRule(r, 'CLAIM', i))
    .filter(Boolean);
  const compiledStatutes = rawStatutes
    .map((r, i) => compileRule(r, 'STATUTE', i))
    .filter(Boolean);
  const compiledPublicLeaks = rawPublicLeaks
    .map((r, i) => compileRule(r, 'PUBLIC_LEAK', i))
    .filter(Boolean);

  return {
    blocklistPath,
    forbiddenClaims: mergeRules(DEFAULT_FORBIDDEN_CLAIMS, compiledClaims, mode),
    staleStatutes: mergeRules(DEFAULT_STALE_STATUTES, compiledStatutes, mode),
    publicLeaks: mergeRules(DEFAULT_PUBLIC_LEAKS, compiledPublicLeaks, mode),
  };
}

function collectMarkdownFiles(targetPath, baseDir, out = []) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    if (targetPath.toLowerCase().endsWith('.md')) {
      out.push({ absPath: targetPath, relPath: path.basename(targetPath) });
    }
    return out;
  }

  const entries = fs.readdirSync(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(full, baseDir, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push({
        absPath: full,
        relPath: path.relative(baseDir, full).split(path.sep).join('/'),
      });
    }
  }
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

function trimSnippet(line, maxLen = 140) {
  const clean = line.trim().replace(/\s+/g, ' ');
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Deterministically lints all `*.md` files in `targetDir` (or a single `.md` file).
 */
export function lintCouncilDirectory(
  targetDir,
  { publicMode = false, strict = false, blocklistPath = null } = {}
) {
  const absTarget = path.resolve(targetDir || process.cwd());
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Target path not found: ${absTarget}`);
  }

  const rules = loadLintRuleSet(absTarget, blocklistPath);
  const files = collectMarkdownFiles(absTarget, absTarget);
  const errors = [];
  const warnings = [];

  for (const file of files) {
    const content = fs.readFileSync(file.absPath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const lineNumber = i + 1;

      // 1. Forbidden pre-approval / regulatory overclaims
      for (const rule of rules.forbiddenClaims) {
        const match = line.match(rule.regex);
        if (!match) continue;
        if (rule.allowContext && rule.allowContext.test(line)) continue;
        const finding = {
          severity: rule.severity,
          category: 'forbidden_claim',
          rule: rule.id,
          file: file.relPath,
          line: lineNumber,
          match: match[0],
          message: rule.message,
          snippet: trimSnippet(line),
        };
        if (rule.severity === 'error') errors.push(finding);
        else warnings.push(finding);
      }

      // 2. Stale statute / deprecated rail warnings
      for (const rule of rules.staleStatutes) {
        const match = line.match(rule.regex);
        if (!match) continue;
        if (rule.requiredContext && rule.requiredContext.test(line)) continue;
        const finding = {
          severity: rule.severity,
          category: 'stale_statute',
          rule: rule.id,
          file: file.relPath,
          line: lineNumber,
          match: match[0],
          message: rule.message,
          snippet: trimSnippet(line),
        };
        if (rule.severity === 'error') errors.push(finding);
        else warnings.push(finding);
      }

      // 3. Private-vs-Public leak checks (--public mode)
      if (publicMode) {
        for (const rule of rules.publicLeaks) {
          const match = line.match(rule.regex);
          if (!match) continue;
          const finding = {
            severity: rule.severity,
            category: 'public_leak',
            rule: rule.id,
            file: file.relPath,
            line: lineNumber,
            match: match[0].trim(),
            message: rule.message,
            snippet: trimSnippet(line),
          };
          if (rule.severity === 'error') errors.push(finding);
          else warnings.push(finding);
        }

        // Also enforce Secret Firewall token rules in --public mode
        const secretHits = detectSecretViolations(line);
        for (const hit of secretHits) {
          // Avoid duplicating TIER3_OPERATOR_LOCAL already caught by PUBLIC_LEAK_TIER3_LOCAL
          if (hit.rule === 'TIER3_OPERATOR_LOCAL') continue;
          errors.push({
            severity: 'error',
            category: 'public_leak',
            rule: `PUBLIC_SECRET_${hit.rule}`,
            file: file.relPath,
            line: lineNumber,
            match: hit.rule,
            message: hit.message,
            snippet: trimSnippet(line),
          });
        }
      }
    }
  }

  const hasHardFail = errors.length > 0 || (strict && warnings.length > 0);
  const status = hasHardFail ? 'FAIL' : warnings.length > 0 ? 'WARN' : 'PASS';

  return {
    status,
    valid: !hasHardFail,
    targetDir: absTarget,
    publicMode: Boolean(publicMode),
    strict: Boolean(strict),
    blocklistPath: rules.blocklistPath,
    filesScanned: files.length,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    findings: [...errors, ...warnings],
  };
}

export function formatCouncilLintSummary(res) {
  const lines = [
    `HarnessKit Council Lint: ${res.status}`,
    `- Target: ${res.targetDir}`,
    `- Files Scanned: ${res.filesScanned} (*.md)`,
    `- Mode: ${res.publicMode ? 'public (leak firewall ON)' : 'internal'}${res.strict ? ' + strict' : ''}`,
    `- Blocklist Override: ${res.blocklistPath || 'built-in defaults'}`,
    `- Errors: ${res.errorCount} | Warnings: ${res.warningCount}`,
  ];

  if (res.errors.length > 0) {
    lines.push('', 'Errors (Hard Fail):');
    for (const e of res.errors) {
      lines.push(`  - [ERROR] ${e.file}:${e.line} [${e.rule}] ${e.message}`);
    }
  }

  if (res.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const w of res.warnings) {
      lines.push(`  - [WARN]  ${w.file}:${w.line} [${w.rule}] ${w.message}`);
    }
  }

  return lines.join('\n') + '\n';
}
