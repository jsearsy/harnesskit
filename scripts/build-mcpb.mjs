#!/usr/bin/env node
/**
 * HarnessKit — Deterministic Zero-Dependency `.mcpb` Bundle Builder (MCPB Manifest v0.3).
 *
 * Produces a bit-for-bit reproducible ZIP archive (ZIP_STORED, fixed DOS timestamp)
 * containing manifest.json, package.json, LICENSE, bin/harnesskit.mjs, and src/*.mjs.
 * Zero runtime npm dependencies — pure Node.js 22 stdlib.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAvailableTools } from '../src/mcp-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildDeterministicZip(entries) {
  // Fixed DOS date/time: 2026-12-26 00:00:00 (deterministic across machines)
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 26;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);
    const size = dataBuf.length;
    const mode = entry.executable ? 0o100755 : 0o100644;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4);         // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8);          // compression method: 0 (STORE)
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((mode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const READ_ONLY_TOOLS = getAvailableTools({ allowWrites: false });

function readNormalizedTextBuffer(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return Buffer.from(raw.replace(/\r\n/g, '\n'), 'utf8');
}

const manifest = {
  manifest_version: '0.3',
  name: 'harnesskit',
  display_name: 'HarnessKit - Repo Agent Harnesses, Loops & Graphs',
  version: VERSION,
  description:
    'Read-only-default local MCP server for HarnessKit Levels 0-7 repo audits, strict-gates DAG validation, sub-harness checks, and allowlist-only HUD snapshots (4 read-only tools by default).',
  author: {
    name: 'Hypnotic Assembly LLC',
    url: 'https://github.com/jsearsy',
  },
  repository: {
    type: 'git',
    url: 'https://github.com/jsearsy/harnesskit.git',
  },
  homepage: 'https://github.com/jsearsy/harnesskit#readme',
  documentation: 'https://github.com/jsearsy/harnesskit/blob/main/DOCS.md',
  support: 'https://github.com/jsearsy/harnesskit/issues',
  license: 'MIT',
  keywords: [
    'agent-harness',
    'harness-engineering',
    'loop-engineering',
    'graph-engineering',
    'mcp',
    'claude-code',
  ],
  server: {
    type: 'node',
    entry_point: 'bin/harnesskit.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/bin/harnesskit.mjs', 'mcp'],
    },
  },
  tools: READ_ONLY_TOOLS.map((t) => ({ name: t.name, description: t.description })),
};

const srcFiles = fs
  .readdirSync(path.join(ROOT, 'src'))
  .filter((f) => f.endsWith('.mjs'))
  .sort();

const entries = [
  { name: 'LICENSE', data: readNormalizedTextBuffer(path.join(ROOT, 'LICENSE')), executable: false },
  { name: 'bin/harnesskit.mjs', data: readNormalizedTextBuffer(path.join(ROOT, 'bin/harnesskit.mjs')), executable: true },
  { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'), executable: false },
  { name: 'package.json', data: readNormalizedTextBuffer(path.join(ROOT, 'package.json')), executable: false },
  ...srcFiles.map((f) => ({
    name: `src/${f}`,
    data: readNormalizedTextBuffer(path.join(ROOT, 'src', f)),
    executable: false,
  })),
].sort((a, b) => a.name.localeCompare(b.name));

const outArg = process.argv[2] || path.join(ROOT, `harnesskit-${VERSION}.mcpb`);
const zipBuf = buildDeterministicZip(entries);
fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
fs.writeFileSync(outArg, zipBuf);

const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
console.log(JSON.stringify({ file: path.resolve(outArg), version: VERSION, bytes: zipBuf.length, sha256, entries: entries.map((e) => e.name) }, null, 2));
