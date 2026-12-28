#!/usr/bin/env node
// Emit .br/.gz sidecars for built client assets so Caddy's file_server
// precompressed directive can serve them without on-the-fly compression.
// Usage: node scripts/precompress.mjs [distDir]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, '..');
const distDir = path.resolve(process.argv[2] ?? path.join(clientDir, 'dist'));
const COMPRESSIBLE = new Set(['.js', '.css', '.html', '.json', '.svg', '.wasm', '.txt']);
const SKIP_BR_MIN_BYTES = Number(process.env.PRECOMPRESS_BR_MIN_BYTES ?? '0');
const SKIP_GZ_OVER_BYTES = Number(process.env.PRECOMPRESS_GZ_SKIP_OVER_BYTES ?? '0');
// Large already-compressed-on-wire bundles (e.g. rnnoise ~4.8MB) only need br
// sidecars by default; Caddy falls back to dynamic gzip for older clients.
const DEFAULT_BR_ONLY_OVER = 2_000_000;
const brOnlyOver = Number(process.env.PRECOMPRESS_BR_ONLY_OVER ?? DEFAULT_BR_ONLY_OVER);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

if (!fs.existsSync(distDir)) {
  console.error(`precompress: dist directory not found: ${distDir}`);
  process.exit(1);
}

let count = 0;
let bytes = 0;
for (const file of walk(distDir)) {
  if (file.endsWith('.gz') || file.endsWith('.br')) continue;
  const ext = path.extname(file).toLowerCase();
  if (!COMPRESSIBLE.has(ext)) continue;
  const raw = fs.readFileSync(file);
  if (raw.length < 256) continue;
  const brPath = `${file}.br`;
  const gzPath = `${file}.gz`;
  const sources = fs.existsSync(gzPath) || fs.existsSync(brPath) ? null : raw;
  if (!sources) continue;
  if (raw.length >= SKIP_BR_MIN_BYTES) {
    const br = zlib.brotliCompressSync(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 },
    });
    fs.writeFileSync(brPath, br);
    count += 1;
    bytes += br.length;
  }
  const brOnly = raw.length > brOnlyOver;
  if (!brOnly && !(SKIP_GZ_OVER_BYTES > 0 && raw.length > SKIP_GZ_OVER_BYTES)) {
    const gz = zlib.gzipSync(raw, { level: 9 });
    fs.writeFileSync(gzPath, gz);
    count += 1;
    bytes += gz.length;
  }
}
console.log(`precompress: wrote ${count} sidecars (${(bytes / 1024).toFixed(1)} KiB)`);
