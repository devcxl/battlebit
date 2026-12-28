#!/usr/bin/env node
// Static client package budget gate.
// Usage: node client/scripts/perf-budget.mjs [--dist dist] [--out report.json] [--json]
// Asserts:
//   - dist total <= 15 MiB
//   - first-screen critical entry assets <= 1.5 MiB gzip
//   - entry + on-demand default map/model assets <= 1.5 MiB gzip
//   - no raw baked render.json/collision.json (15MB) in dist
//   - largest non-voice JS chunk <= 1 MiB (lazy rnnoise voice wasm bundle is exempt)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const distDir = path.resolve(arg('dist', path.join(clientDir, 'dist')));
const outPath = arg('out', '');
const jsonOnly = args.includes('--json');

const MiB = 1024 * 1024;
const BUDGET = {
  distTotalBytes: 15 * MiB,
  entryCriticalGzipBytes: 1.5 * MiB,
  entryPlusWorldGzipBytes: 1.5 * MiB,
  maxNonVoiceJsBytes: 1 * MiB,
  interactiveMs: 2000,
  worldReadyMs: 5000,
};

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function gzipBytesFor(filePath) {
  const raw = fs.readFileSync(filePath);
  if (filePath.endsWith('.gz')) return raw.length;
  if (filePath.endsWith('.br')) return raw.length;
  return zlib.gzipSync(raw, { level: 9 }).length;
}

function fileGzip(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return gzipBytesFor(filePath);
}

if (!fs.existsSync(distDir)) {
  console.error(`perf-budget: dist directory not found: ${distDir} (run npm run build first)`);
  process.exit(2);
}

const files = walk(distDir);
const totalBytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
const indexHtmlPath = path.join(distDir, 'index.html');
if (!fs.existsSync(indexHtmlPath)) {
  console.error('perf-budget: dist/index.html missing');
  process.exit(2);
}
const html = fs.readFileSync(indexHtmlPath, 'utf8');
const entryUrls = new Set();
for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
  entryUrls.add(match[1]);
}

const entryAssets = [];
let entryCriticalBytes = gzipBytesFor(indexHtmlPath);
entryAssets.push({ url: '/index.html', gzipBytes: entryCriticalBytes });
for (const url of entryUrls) {
  const filePath = path.join(distDir, url.replace(/^\//, ''));
  if (!fs.existsSync(filePath)) {
    console.error(`perf-budget: entry asset missing in dist: ${url}`);
    process.exit(2);
  }
  const gz = gzipBytesFor(filePath);
  entryCriticalBytes += gz;
  entryAssets.push({ url, gzipBytes: gz, rawBytes: fs.statSync(filePath).size });
}

// Default map (saltline-2km) + baked model asset requested on world load.
const worldAssetUrls = [
  '/maps/saltline-2km/render.meta.json',
  '/maps/saltline-2km/terrain.bin.gz',
  '/maps/saltline-2km/source.order.json',
  '/models/models.baked.json.gz',
];
const worldAssets = [];
let worldAssetBytes = 0;
for (const url of worldAssetUrls) {
  const filePath = path.join(distDir, url.replace(/^\//, ''));
  if (!fs.existsSync(filePath)) {
    console.error(`perf-budget: expected lazy asset missing in dist: ${url}`);
    process.exit(2);
  }
  const gz = gzipBytesFor(filePath);
  worldAssetBytes += gz;
  worldAssets.push({ url, gzipBytes: gz, rawBytes: fs.statSync(filePath).size });
}

const rawMapFiles = files.filter((file) => /\/(render|collision)\.json$/.test(file));
const jsChunks = files
  .filter((file) => file.endsWith('.js'))
  .map((file) => ({
    file: path.relative(distDir, file),
    bytes: fs.statSync(file).size,
  }))
  .sort((a, b) => b.bytes - a.bytes);
const nonVoiceChunks = jsChunks.filter((chunk) => !/rnnoise/i.test(chunk.file));
const largestNonVoice = nonVoiceChunks[0] ?? { file: '', bytes: 0 };

const checks = [
  {
    name: 'dist total <= 15 MiB',
    actual: totalBytes,
    budget: BUDGET.distTotalBytes,
    pass: totalBytes <= BUDGET.distTotalBytes,
  },
  {
    name: 'entry critical transfer <= 1.5 MiB gzip',
    actual: entryCriticalBytes,
    budget: BUDGET.entryCriticalGzipBytes,
    pass: entryCriticalBytes <= BUDGET.entryCriticalGzipBytes,
  },
  {
    name: 'entry + default map/model transfer <= 1.5 MiB gzip',
    actual: entryCriticalBytes + worldAssetBytes,
    budget: BUDGET.entryPlusWorldGzipBytes,
    pass: entryCriticalBytes + worldAssetBytes <= BUDGET.entryPlusWorldGzipBytes,
  },
  {
    name: 'no raw 15MB baked render/collision json in dist',
    actual: rawMapFiles.map((f) => path.relative(distDir, f)),
    budget: [],
    pass: rawMapFiles.length === 0,
  },
  {
    name: 'largest non-voice JS chunk <= 1 MiB',
    actual: largestNonVoice.bytes,
    budget: BUDGET.maxNonVoiceJsBytes,
    pass: largestNonVoice.bytes <= BUDGET.maxNonVoiceJsBytes,
  },
];

const report = {
  generatedAt: new Date().toISOString(),
  distDir,
  budget: BUDGET,
  distTotalBytes: totalBytes,
  entryCriticalBytes,
  worldAssetBytes,
  entryPlusWorldBytes: entryCriticalBytes + worldAssetBytes,
  entryAssets,
  worldAssets,
  largestJsChunks: jsChunks.slice(0, 8),
  checks,
  ok: checks.every((check) => check.pass),
};

if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
}
if (jsonOnly) {
  console.log(JSON.stringify(report));
} else {
  console.log(
    `perf-budget: dist=${(totalBytes / MiB).toFixed(2)}MiB entry=${(entryCriticalBytes / 1024).toFixed(1)}KiB ` +
      `entry+map/model=${((entryCriticalBytes + worldAssetBytes) / 1024).toFixed(1)}KiB ` +
      `largestNonVoiceJS=${(largestNonVoice.bytes / 1024).toFixed(1)}KiB`,
  );
  for (const check of checks) {
    const status = check.pass ? 'PASS' : 'FAIL';
    const actual =
      typeof check.actual === 'number'
        ? `${check.actual} (${(check.actual / 1024).toFixed(1)} KiB)`
        : JSON.stringify(check.actual);
    console.log(`  [${status}] ${check.name}: actual=${actual} budget=${check.budget}`);
  }
}
if (!report.ok) process.exit(1);
