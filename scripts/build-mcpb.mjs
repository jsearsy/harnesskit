#!/usr/bin/env node
/**
 * Deterministic zero-dependency MCPB (MCP Bundle v0.3) builder for HarnessKit.
 *
 * Uses standard PKZIP format (STORE method 0, IEEE CRC-32, fixed DOS timestamp,
 * sorted entries) so the resulting .mcpb archive produces an identical SHA-256
 * hash across every OS and CI runner.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../src/mcp-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const outPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, `harnesskit-${version}.mcpb`);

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
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildManifest() {
  return (
    JSON.stringify(
      {
        manifest_version: '0.3',
        name: 'harnesskit',
        display_name: 'HarnessKit — Repo Agent Harnesses, Loops & Graphs',
        version,
        description:
          'Level 0-7 Agent Harness, Loop, DAG Graph & Enforced Sub-Harness MCP server (10 tools).',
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
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
      },
      null,
      2
    ) + '\n'
  );
}

function createDeterministicZip(entries) {
  // Fixed DOS timestamp: 2026-12-27 00:00:00
  const DOS_TIME = 0x0000;
  const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 27;

  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);
    const size = dataBuf.length;
    const mode = entry.executable ? 0o100755 : 0o100644;

    // Local file header (30 bytes + name)
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4); // version needed
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHdr.writeUInt16LE(0, 8); // compression method: STORE
    localHdr.writeUInt16LE(DOS_TIME, 10);
    localHdr.writeUInt16LE(DOS_DATE, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(size, 18);
    localHdr.writeUInt32LE(size, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, dataBuf);

    // Central directory header (46 bytes + name)
    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE((3 << 8) | 20, 4); // UNIX + version 2.0
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(0, 10); // STORE
    centralHdr.writeUInt16LE(DOS_TIME, 12);
    centralHdr.writeUInt16LE(DOS_DATE, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(size, 20);
    centralHdr.writeUInt32LE(size, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE((mode << 16) >>> 0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const srcFiles = fs
  .readdirSync(path.join(ROOT, 'src'))
  .filter((f) => f.endsWith('.mjs'))
  .sort();

const entries = [
  { name: 'manifest.json', data: buildManifest(), executable: false },
  { name: 'package.json', data: fs.readFileSync(path.join(ROOT, 'package.json')), executable: false },
  { name: 'LICENSE', data: fs.readFileSync(path.join(ROOT, 'LICENSE')), executable: false },
  { name: 'bin/harnesskit.mjs', data: fs.readFileSync(path.join(ROOT, 'bin/harnesskit.mjs')), executable: true },
  ...srcFiles.map((f) => ({
    name: `src/${f}`,
    data: fs.readFileSync(path.join(ROOT, 'src', f)),
    executable: false,
  })),
];

const zipBuf = createDeterministicZip(entries);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, zipBuf);

const sha256 = createHash('sha256').update(zipBuf).digest('hex');
console.log(JSON.stringify({ outPath, version, bytes: zipBuf.length, files: entries.length, sha256 }, null, 2));
