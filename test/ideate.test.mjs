import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_ORTHOGONAL_LENSES,
  GENESIS_HASH,
  SPEC_VERSION,
  auditIdeationRun,
  initIdeationRun,
  logIdeationPass,
  sealIdeationRun,
  verifyIdeationCertificate,
} from '../src/ideate.mjs';
import { verifyTimeline } from '../src/timeline.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/harnesskit.mjs');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesskit-ideate-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'ideate-demo', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
  );
  return dir;
}

function runCli(args, cwd, extraEnv = {}) {
  return spawnSync('node', [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

function seedStrictSevenPassRun(dir, slug = 'q1-zero-egress-wedge') {
  initIdeationRun(dir, {
    slug,
    theme: 'Zero-egress AI compliance wedges for regulated engineering teams',
    constraints: ['Zero external SaaS egress', 'Under $5k R&D cap', 'Deterministic verification'],
    antiPortfolioPath: 'docs/anti-portfolio.md',
  });

  // Pass 0 — Constraints & Anti-Portfolio (human)
  logIdeationPass(dir, {
    slug,
    pass: 0,
    authorType: 'human',
    actor: 'jsearsy',
    summary: 'Locked constraints, anti-portfolio exclusions, and $5k R&D cap before divergence.',
    candidatesIn: 0,
    candidatesOut: 0,
    humanRationale: 'Establish strict zero-egress boundaries and reject thin LLM wrapper ideas upfront.',
    ts: '2026-12-27T10:00:00.000Z',
  });

  // Pass 1 — 5 distinct orthogonal lenses (agent)
  const fiveLenses = DEFAULT_ORTHOGONAL_LENSES.slice(0, 5);
  fiveLenses.forEach((lens, idx) => {
    logIdeationPass(dir, {
      slug,
      pass: 1,
      authorType: 'agent',
      actor: `lens-agent-${idx + 1}`,
      lens,
      summary: `Diverged 4 candidate wedges through orthogonal lens "${lens}".`,
      candidatesIn: 0,
      candidatesOut: 4,
      ts: `2026-12-27T10:0${idx + 1}:00.000Z`,
    });
  });

  // Pass 2 — 4-Vector Asymmetric Mutation (agent)
  logIdeationPass(dir, {
    slug,
    pass: 2,
    authorType: 'agent',
    actor: 'mutation-agent',
    summary: 'Applied 4-vector asymmetric mutation (inversion, unbundling, local-first, cryptographic proof) across 20 candidates.',
    candidatesIn: 20,
    candidatesOut: 12,
    ts: '2026-12-27T10:10:00.000Z',
  });

  // Pass 3 — Primary-Source Myth-Busting with 10 unique verified https:// URLs (agent)
  const primarySources = [
    'https://www.nist.gov/itl/ai-risk-management-framework',
    'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
    'https://developer.atlassian.com/platform/forge/',
    'https://www.copyright.gov/ai/',
    'https://owasp.org/www-project-top-10-for-large-language-model-applications/',
    'https://csrc.nist.gov/pubs/fips/180-4/upd1/final',
    'https://datatracker.ietf.org/doc/html/rfc8032',
    'https://www.iso.org/standard/81230.html',
    'https://www.sec.gov/rules-regulations',
    'https://www.irs.gov/tax-professionals/section-7216-information-center',
  ];
  logIdeationPass(dir, {
    slug,
    pass: 3,
    authorType: 'agent',
    actor: 'research-agent',
    summary: 'Verified primary statutory, standards, and platform docs across 10 official URLs; busted 3 regulatory myths.',
    sources: primarySources,
    candidatesIn: 12,
    candidatesOut: 8,
    ts: '2026-12-27T10:15:00.000Z',
  });

  // Pass 4 — Adversarial Red-Team & Kill Register (agent)
  logIdeationPass(dir, {
    slug,
    pass: 4,
    authorType: 'agent',
    actor: 'cfo-cco-redteam',
    summary: 'Red-teamed remaining 8 candidates on unit economics, distribution CAC, and legal claim boundaries; killed 6.',
    candidatesIn: 8,
    candidatesOut: 2,
    killedCount: 6,
    killReasons: [
      'Requires paid enterprise outbound sales motion exceeding $5k cap',
      'Depends on deprecated payment rail sunsetting Q1 2027',
      'Platform incumbent bundling erodes standalone pricing power',
      'Unverifiable compliance claim risk',
      'Requires external cloud proxy violating zero-egress invariant',
      'Insufficient recurring audit frequency to justify annual subscription',
    ],
    ts: '2026-12-27T10:20:00.000Z',
  });

  // Pass 5 — Positioning & Commercial Spec (agent)
  logIdeationPass(dir, {
    slug,
    pass: 5,
    authorType: 'agent',
    actor: 'cpo-cmo-agent',
    summary: 'Defined positioning, offline Ed25519 licensing tiers, marketplace distribution, and measurable ROI proof for top 2.',
    candidatesIn: 2,
    candidatesOut: 2,
    ts: '2026-12-27T10:25:00.000Z',
  });

  // Pass 6 — 2028-2030 Future Pre-Mortem (agent)
  logIdeationPass(dir, {
    slug,
    pass: 6,
    authorType: 'agent',
    actor: 'premortem-agent',
    summary: 'Stress-tested both finalists against 2028-2030 native model absorption, platform policy shifts, and cryptographic standards.',
    candidatesIn: 2,
    candidatesOut: 2,
    ts: '2026-12-27T10:30:00.000Z',
  });

  // Pass 7 — Founder Human Selection & Authorship (human)
  logIdeationPass(dir, {
    slug,
    pass: 7,
    authorType: 'human',
    actor: 'jsearsy',
    summary: 'Selected Wedge #1 (Zero-Egress Cryptographic Audit Ledger) for execution and shelved Wedge #2.',
    candidatesIn: 2,
    candidatesOut: 1,
    killedCount: 1,
    killReasons: ['Deferred Wedge #2 to preserve focus on high-velocity Forge/CLI distribution'],
    humanRationale:
      'Wedge #1 directly aligns with our zero-egress architecture, has immediate marketplace pull without enterprise field sales, and survives 2028-2030 model commoditization via cryptographic provenance.',
    ts: '2026-12-27T10:35:00.000Z',
  });
}

test('ideate init -> 7 passes -> audit --strict (100/100) -> unsigned & Ed25519-signed seal + timeline', () => {
  const dir = makeTempRepo();
  const slug = 'wedge-sprint-2027';
  try {
    // 1. CLI init
    const initCli = runCli(
      [
        'ideate',
        'init',
        dir,
        '--slug',
        slug,
        '--theme',
        'Zero-egress engineering governance wedges',
        '--constraints',
        'Zero SaaS egress,Under $5k cap',
        '--anti-portfolio',
        'docs/anti-portfolio.md',
      ],
      dir
    );
    assert.equal(initCli.status, 0, initCli.stderr);
    const initRes = JSON.parse(initCli.stdout);
    assert.equal(initRes.manifest.specVersion, SPEC_VERSION);
    assert.equal(initRes.manifest.lenses.length, 10);
    assert.deepEqual(initRes.manifest.lenses, DEFAULT_ORTHOGONAL_LENSES);
    assert.equal(fs.readFileSync(initRes.provenancePath, 'utf8'), '');

    // Re-init without --force fails safely
    assert.throws(
      () => initIdeationRun(dir, { slug, theme: 'Overwrite attempt' }),
      /already exists/i
    );

    // 2. Log Pass 0 via CLI (human)
    const p0Cli = runCli(
      [
        'ideate',
        'log',
        dir,
        '--slug',
        slug,
        '--pass',
        '0',
        '--author-type',
        'human',
        '--actor',
        'jsearsy',
        '--summary',
        'Set hard constraints and anti-portfolio filter.',
        '--human-rationale',
        'Eliminate thin AI wrappers and keep architecture strictly zero-egress.',
        '--ts',
        '2026-12-27T11:00:00.000Z',
      ],
      dir
    );
    assert.equal(p0Cli.status, 0, p0Cli.stderr);
    const p0 = JSON.parse(p0Cli.stdout);
    assert.equal(p0.entry.id, 'pass-001');
    assert.equal(p0.entry.prevHash, GENESIS_HASH);
    assert.match(p0.entry.entryHash, /^[0-9a-f]{64}$/);

    // Log Passes 1..6 via API + Pass 7 via CLI
    for (let i = 0; i < 5; i++) {
      logIdeationPass(dir, {
        slug,
        pass: 1,
        authorType: 'agent',
        actor: `lens-subagent-${i + 1}`,
        lens: DEFAULT_ORTHOGONAL_LENSES[i],
        summary: `Explored orthogonal lens ${DEFAULT_ORTHOGONAL_LENSES[i]}.`,
        candidatesIn: 0,
        candidatesOut: 3,
        ts: `2026-12-27T11:0${i + 1}:00.000Z`,
      });
    }

    logIdeationPass(dir, {
      slug,
      pass: 2,
      authorType: 'agent',
      actor: 'mutation-subagent',
      summary: 'Mutated 15 candidates across 4 asymmetric vectors.',
      candidatesIn: 15,
      candidatesOut: 10,
      ts: '2026-12-27T11:10:00.000Z',
    });

    logIdeationPass(dir, {
      slug,
      pass: 3,
      authorType: 'agent',
      actor: 'research-subagent',
      summary: 'Verified 10 primary-source URLs and refuted 4 market myths.',
      sources: [
        'https://www.nist.gov/itl/ai-risk-management-framework',
        'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
        'https://developer.atlassian.com/platform/forge/',
        'https://www.copyright.gov/ai/',
        'https://owasp.org/www-project-top-10-for-large-language-model-applications/',
        'https://csrc.nist.gov/pubs/fips/180-4/upd1/final',
        'https://datatracker.ietf.org/doc/html/rfc8032',
        'https://www.iso.org/standard/81230.html',
        'https://www.sec.gov/rules-regulations',
        'https://www.irs.gov/tax-professionals/section-7216-information-center',
      ],
      candidatesIn: 10,
      candidatesOut: 6,
      ts: '2026-12-27T11:15:00.000Z',
    });

    logIdeationPass(dir, {
      slug,
      pass: 4,
      authorType: 'agent',
      actor: 'redteam-subagent',
      summary: 'Killed 4 weak candidates after CFO/CCO adversarial review.',
      candidatesIn: 6,
      candidatesOut: 2,
      killedCount: 4,
      killReasons: [
        'High CAC enterprise sales dependency',
        'Violates zero-egress rule',
        'No recurring compliance trigger',
        'Commoditized by native IDE plugins',
      ],
      ts: '2026-12-27T11:20:00.000Z',
    });

    logIdeationPass(dir, {
      slug,
      pass: 5,
      authorType: 'agent',
      actor: 'commercial-subagent',
      summary: 'Authored positioning, pricing ladder, and packaging spec.',
      candidatesIn: 2,
      candidatesOut: 2,
      ts: '2026-12-27T11:25:00.000Z',
    });

    logIdeationPass(dir, {
      slug,
      pass: 6,
      authorType: 'agent',
      actor: 'premortem-subagent',
      summary: 'Modeled 2028-2030 frontier model absorption and regulatory shifts.',
      candidatesIn: 2,
      candidatesOut: 2,
      ts: '2026-12-27T11:30:00.000Z',
    });

    const p7Cli = runCli(
      [
        'ideate',
        'log',
        dir,
        '--slug',
        slug,
        '--pass',
        '7',
        '--author-type',
        'human',
        '--actor',
        'jsearsy',
        '--summary',
        'Selected final product wedge and locked execution mandate.',
        '--candidates-in',
        '2',
        '--candidates-out',
        '1',
        '--killed',
        '1',
        '--kill-reason',
        'Deferred secondary wedge to focus engineering velocity',
        '--human-rationale',
        'Strongest zero-egress moat and direct alignment with Marketplace distribution.',
        '--ts',
        '2026-12-27T11:35:00.000Z',
      ],
      dir
    );
    assert.equal(p7Cli.status, 0, p7Cli.stderr);

    // 3. Audit --strict via CLI -> 100/100 PASS
    const auditCli = runCli(['ideate', 'audit', dir, '--slug', slug, '--strict', '--json'], dir);
    assert.equal(auditCli.status, 0, auditCli.stderr);
    const auditRes = JSON.parse(auditCli.stdout);
    assert.equal(auditRes.ok, true);
    assert.equal(auditRes.score, 100);
    assert.equal(auditRes.chainValid, true);
    assert.equal(auditRes.violations.length, 0);
    assert.equal(auditRes.stats.distinctPass1LensCount, 5);
    assert.equal(auditRes.stats.pass3UniqueSourcesCount, 10);
    assert.equal(auditRes.stats.humanEntries, 2);
    assert.equal(auditRes.stats.agentEntries, 10);

    // 4. Unsigned seal + --log-timeline via CLI
    const unsignedSealCli = runCli(
      ['ideate', 'seal', dir, '--slug', slug, '--strict', '--log-timeline', '--json'],
      dir
    );
    assert.equal(unsignedSealCli.status, 0, unsignedSealCli.stderr);
    const unsignedSeal = JSON.parse(unsignedSealCli.stdout);
    assert.equal(unsignedSeal.sealed, true);
    assert.equal(unsignedSeal.signed, false);
    assert.equal(unsignedSeal.certificate.signature, null);
    assert.equal(unsignedSeal.certificate.audit.score, 100);
    assert.equal(unsignedSeal.certificate.evidence.totalVerifiedSourceUrlsCount, 10);
    assert.ok(unsignedSeal.timelineEvent);
    assert.equal(unsignedSeal.timelineEvent.id, 'evt-001');

    const unsignedVerify = verifyIdeationCertificate(unsignedSeal.certificate);
    assert.equal(unsignedVerify.valid, true);
    assert.equal(unsignedVerify.digestValid, true);
    assert.equal(unsignedVerify.signatureValid, null);

    // Verify decision timeline stays valid after --log-timeline
    const tlVerify = verifyTimeline(dir);
    assert.equal(tlVerify.valid, true, tlVerify.errors.join('; '));
    assert.equal(tlVerify.eventCount, 1);

    // 5. Ed25519-signed seal via ephemeral test key env var
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    const signedSealCli = runCli(
      ['ideate', 'seal', dir, '--slug', slug, '--strict', '--key-env', 'TEST_IDEATE_ED25519_KEY', '--json'],
      dir,
      { TEST_IDEATE_ED25519_KEY: privatePem }
    );
    assert.equal(signedSealCli.status, 0, signedSealCli.stderr);
    const signedSeal = JSON.parse(signedSealCli.stdout);
    assert.equal(signedSeal.signed, true);
    assert.equal(signedSeal.certificate.signature.algorithm, 'Ed25519');
    assert.equal(signedSeal.certificate.signature.keyEnv, 'TEST_IDEATE_ED25519_KEY');

    const certOnDiskRaw = fs.readFileSync(signedSeal.certificatePath, 'utf8');
    assert.equal(certOnDiskRaw.includes('PRIVATE KEY'), false);

    const signedVerify = verifyIdeationCertificate(JSON.parse(certOnDiskRaw));
    assert.equal(signedVerify.valid, true);
    assert.equal(signedVerify.digestValid, true);
    assert.equal(signedVerify.signatureValid, true);

    // Tampering with certificate payload breaks signature verification
    const tamperedCert = structuredClone(signedSeal.certificate);
    tamperedCert.authorship.humanEntries = 99;
    const tamperedVerify = verifyIdeationCertificate(tamperedCert);
    assert.equal(tamperedVerify.valid, false);
    assert.equal(tamperedVerify.digestValid, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ideate hash-chain tamper detection fails audit and blocks seal on 1-byte provenance edit', () => {
  const dir = makeTempRepo();
  const slug = 'tamper-check';
  try {
    seedStrictSevenPassRun(dir, slug);

    const before = auditIdeationRun(dir, { slug, strict: true });
    assert.equal(before.ok, true);
    assert.equal(before.score, 100);

    // Flip 1 byte in provenance.jsonl (change 'Locked' -> 'Socked' in line 1)
    const provPath = path.join(dir, '.harness/ideation', slug, 'provenance.jsonl');
    const original = fs.readFileSync(provPath, 'utf8');
    assert.ok(original.includes('Locked constraints'));
    const tampered = original.replace('Locked constraints', 'Socked constraints');
    assert.equal(Buffer.byteLength(original), Buffer.byteLength(tampered));
    fs.writeFileSync(provPath, tampered, 'utf8');

    const after = auditIdeationRun(dir, { slug, strict: true });
    assert.equal(after.ok, false);
    assert.equal(after.chainValid, false);
    assert.ok(after.score < 100);
    assert.ok(after.violations.some((v) => v.code === 'CHAIN_TAMPERED'));
    const chainCheck = after.checks.find((c) => c.id === 'CHAIN_INTEGRITY');
    assert.equal(chainCheck.passed, false);

    // CLI audit exits non-zero
    const cliAudit = runCli(['ideate', 'audit', dir, '--slug', slug, '--strict'], dir);
    assert.equal(cliAudit.status, 1);

    // Cannot seal or append onto tampered chain
    assert.throws(() => sealIdeationRun(dir, { slug, strict: true }), /Cannot seal/i);
    assert.throws(
      () =>
        logIdeationPass(dir, {
          slug,
          pass: 7,
          authorType: 'human',
          actor: 'jsearsy',
          summary: 'Attempt append after tampering',
          humanRationale: 'Should fail because existing chain is broken',
        }),
      /tampered provenance chain/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ideate Secret & Tier-3 Firewall blocks tokens, private keys, .env, and personal emails', () => {
  const dir = makeTempRepo();
  const slug = 'firewall-test';
  try {
    // Blocked in init manifest
    assert.throws(
      () =>
        initIdeationRun(dir, {
          slug,
          theme: 'Contact alice@gmail.com for review',
        }),
      /PERSONAL_EMAIL/i
    );

    initIdeationRun(dir, {
      slug,
      theme: 'Clean governance ideation run',
    });

    const provPath = path.join(dir, '.harness/ideation', slug, 'provenance.jsonl');

    const forbiddenPayloads = [
      { label: 'GitHub ghp_ token', summary: 'Found key ghp_1234567890abcdefghijklmnop in logs', pattern: /GITHUB_TOKEN/ },
      { label: 'GitHub fine-grained PAT', summary: 'Using github_pat_11AABBCCDD_xyz123', pattern: /GITHUB_PAT_FINE/ },
      { label: 'Stripe live key', summary: 'Payment rail sk_live_51abcdef12345', pattern: /STRIPE_KEY/ },
      { label: 'APIFY_TOKEN reference', summary: 'Inject APIFY_TOKEN into worker', pattern: /SECRET_ENV_VAR_REF|CREDENTIAL_ASSIGNMENT/ },
      { label: 'PEM private key block', summary: '-----BEGIN PRIVATE KEY----- MIIB...', pattern: /PRIVATE_KEY_BLOCK/ },
      { label: 'Personal Gmail', summary: 'Founder email testuser@gmail.com', pattern: /PERSONAL_EMAIL/ },
      { label: 'Personal Proton email', summary: 'Backup contact founder@proton.me', pattern: /PERSONAL_EMAIL/ },
      { label: 'Tier-3 operator.local.json', summary: 'Copied notes from .harness/operator.local.json', pattern: /TIER3_OPERATOR_LOCAL/ },
      { label: '.env reference', summary: 'Loaded values from .env.local during research', pattern: /DOTENV_REF/ },
    ];

    for (const tc of forbiddenPayloads) {
      assert.throws(
        () =>
          logIdeationPass(dir, {
            slug,
            pass: 0,
            authorType: 'agent',
            actor: 'research-agent',
            summary: tc.summary,
          }),
        tc.pattern,
        `Expected firewall rejection for ${tc.label}`
      );
    }

    // Zero entries should have been written to provenance.jsonl
    assert.equal(fs.readFileSync(provPath, 'utf8'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ideate fails USCO Pass 7 human-authorship check when 0 human entries exist and enforces humanRationale', () => {
  const dir = makeTempRepo();
  const slug = 'agent-only-run';
  try {
    initIdeationRun(dir, {
      slug,
      theme: 'Testing human authorship provenance gate',
    });

    // Human pass without humanRationale must be rejected at log time
    assert.throws(
      () =>
        logIdeationPass(dir, {
          slug,
          pass: 7,
          authorType: 'human',
          actor: 'jsearsy',
          summary: 'Selected idea without rationale',
        }),
      /humanRationale/i
    );

    // Log all 8 passes (0..7) strictly as authorType: 'agent'
    logIdeationPass(dir, {
      slug,
      pass: 0,
      authorType: 'agent',
      actor: 'agent-0',
      summary: 'Pass 0 constraints',
      ts: '2026-12-27T12:00:00.000Z',
    });
    for (let i = 0; i < 3; i++) {
      logIdeationPass(dir, {
        slug,
        pass: 1,
        authorType: 'agent',
        actor: `agent-1-${i}`,
        lens: DEFAULT_ORTHOGONAL_LENSES[i],
        summary: `Pass 1 lens ${i}`,
        ts: `2026-12-27T12:0${i + 1}:00.000Z`,
      });
    }
    logIdeationPass(dir, {
      slug,
      pass: 2,
      authorType: 'agent',
      actor: 'agent-2',
      summary: 'Pass 2 mutation',
      ts: '2026-12-27T12:10:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 3,
      authorType: 'agent',
      actor: 'agent-3',
      summary: 'Pass 3 sources',
      sources: [
        'https://www.nist.gov/itl/ai-risk-management-framework',
        'https://www.copyright.gov/ai/',
        'https://datatracker.ietf.org/doc/html/rfc8032',
      ],
      ts: '2026-12-27T12:15:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 4,
      authorType: 'agent',
      actor: 'agent-4',
      summary: 'Pass 4 red-team kills',
      killedCount: 2,
      killReasons: ['Too slow to monetize', 'No moat'],
      ts: '2026-12-27T12:20:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 5,
      authorType: 'agent',
      actor: 'agent-5',
      summary: 'Pass 5 commercial spec',
      ts: '2026-12-27T12:25:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 6,
      authorType: 'agent',
      actor: 'agent-6',
      summary: 'Pass 6 2028-2030 pre-mortem',
      ts: '2026-12-27T12:30:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 7,
      authorType: 'agent',
      actor: 'agent-7',
      summary: 'Agent attempted final selection without founder',
      ts: '2026-12-27T12:35:00.000Z',
    });

    const audit = auditIdeationRun(dir, { slug, strict: false });
    assert.equal(audit.ok, false);
    assert.equal(audit.score, 90);
    assert.equal(audit.stats.humanEntries, 0);
    const p7Check = audit.checks.find((c) => c.id === 'PASS_7_HUMAN_PROVENANCE');
    assert.equal(p7Check.passed, false);

    // Sealing must be refused until a human-authored Pass 7 selection is logged
    assert.throws(() => sealIdeationRun(dir, { slug }), /PASS_7_HUMAN_PROVENANCE/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ideate validates strict vs standard thresholds, https-only sources, and safe slug/paths', () => {
  const dir = makeTempRepo();
  const slug = 'threshold-check';
  try {
    // Reject path traversal slug and unsafe anti-portfolio path
    assert.throws(() => initIdeationRun(dir, { slug: '../escape', theme: 'Bad slug' }), /Invalid slug/i);
    assert.throws(
      () => initIdeationRun(dir, { slug, theme: 'Bad path', antiPortfolioPath: '../../etc/passwd' }),
      /safe repo-relative path/i
    );

    initIdeationRun(dir, { slug, theme: 'Threshold validation run' });

    // Reject insecure http:// URL in sources
    assert.throws(
      () =>
        logIdeationPass(dir, {
          slug,
          pass: 3,
          authorType: 'agent',
          actor: 'research-agent',
          summary: 'Attempted non-HTTPS source',
          sources: ['http://example.com/insecure'],
        }),
      /valid https:\/\/ URL/i
    );

    // Seed minimum standard run (3 lenses, 3 HTTPS URLs)
    logIdeationPass(dir, {
      slug,
      pass: 0,
      authorType: 'agent',
      actor: 'a0',
      summary: 'Constraints set',
      ts: '2026-12-27T13:00:00.000Z',
    });
    for (let i = 0; i < 3; i++) {
      logIdeationPass(dir, {
        slug,
        pass: 1,
        authorType: 'agent',
        actor: `a1-${i}`,
        lens: DEFAULT_ORTHOGONAL_LENSES[i],
        summary: `Lens ${i}`,
        ts: `2026-12-27T13:0${i + 1}:00.000Z`,
      });
    }
    logIdeationPass(dir, {
      slug,
      pass: 2,
      authorType: 'agent',
      actor: 'a2',
      summary: 'Mutation pass',
      ts: '2026-12-27T13:10:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 3,
      authorType: 'agent',
      actor: 'a3',
      summary: '3 primary URLs',
      sources: [
        'https://www.nist.gov/itl/ai-risk-management-framework',
        'https://www.copyright.gov/ai/',
        'https://datatracker.ietf.org/doc/html/rfc8032',
      ],
      ts: '2026-12-27T13:15:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 4,
      authorType: 'agent',
      actor: 'a4',
      summary: 'Red-team kills',
      killedCount: 1,
      killReasons: ['Insufficient margin'],
      ts: '2026-12-27T13:20:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 5,
      authorType: 'agent',
      actor: 'a5',
      summary: 'Commercial spec',
      ts: '2026-12-27T13:25:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 6,
      authorType: 'agent',
      actor: 'a6',
      summary: '2028-2030 pre-mortem',
      ts: '2026-12-27T13:30:00.000Z',
    });
    logIdeationPass(dir, {
      slug,
      pass: 7,
      authorType: 'human',
      actor: 'jsearsy',
      summary: 'Founder selected winner',
      humanRationale: 'Best capital efficiency and deterministic moat.',
      ts: '2026-12-27T13:35:00.000Z',
    });

    // Standard mode passes 100/100
    const stdAudit = auditIdeationRun(dir, { slug, strict: false });
    assert.equal(stdAudit.ok, true);
    assert.equal(stdAudit.score, 100);

    // Strict mode fails Pass 1 (3/5 lenses) and Pass 3 (3/10 URLs)
    const strictAudit = auditIdeationRun(dir, { slug, strict: true });
    assert.equal(strictAudit.ok, false);
    assert.equal(strictAudit.score, 78);
    assert.equal(strictAudit.checks.find((c) => c.id === 'PASS_1_ORTHOGONAL_LENSES').passed, false);
    assert.equal(strictAudit.checks.find((c) => c.id === 'PASS_3_PRIMARY_SOURCES').passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
