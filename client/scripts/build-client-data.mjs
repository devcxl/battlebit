#!/usr/bin/env node
// Build-time compiler for client runtime map/model assets.
//
// Saltline 2km render.json/collision.json are ~15MB pretty-printed JSON each,
// dominated by the 1025x1025 terrain heightfield. Shipping them through
// `?raw` created 15MB JS chunks and a long main-thread JSON.parse. Instead we
// pre-generate compact, gzip-compressed assets under client/public:
//
//   maps/<mapId>/render.meta.json       render package without terrain.heights
//   maps/<mapId>/collision.meta.json    collision package without terrain.heights
//   maps/<mapId>/terrain.bin.gz         shared heightfield (BBT1 int16 row-delta)
//   maps/<mapId>/source.order.json      destructible bitmap source order
//   models/models.baked.json.gz         minified baked model bundle
//
// Source files under shared/ are never modified; hash gates on the baked
// JSON packages stay intact and generated metadata keeps the original
// sourceHash/contentHash values. The script is deterministic.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(clientDir, '..');
const sharedDir = path.join(repoRoot, 'shared');
const publicDir = path.join(clientDir, 'public');

const MAPS = ['training-400m', 'saltline-2km', 'golden-frontline'];
const TERRAIN_SCALE = 1000; // source heights are quantized to 1mm by mapbake

function writeFileIfChanged(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const current = fs.readFileSync(filePath);
    const next = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (current.equals(next)) return false;
  }
  fs.writeFileSync(filePath, data);
  return true;
}

function expect(condition, message) {
  if (!condition) throw new Error(`build-client-data: ${message}`);
}

/**
 * Encodes a heightfield into the BBT1 binary format:
 *   magic "BBT1" (4 bytes) | version u32 | encoding u32 | scale u32 |
 *   samplesPerSide u32 | sampleCount u32 | int16 row-delta samples (LE)
 * Row-major z outer, x inner; delta restarts at 0 on each row.
 */
export function encodeTerrainBinary(heights, samplesPerSide) {
  expect(
    heights.length === samplesPerSide * samplesPerSide,
    `height sample count ${heights.length} != ${samplesPerSide}^2`,
  );
  const headerBytes = 24;
  const out = Buffer.alloc(headerBytes + heights.length * 2);
  out.write('BBT1', 0, 'ascii');
  out.writeUInt32LE(1, 4);
  out.writeUInt32LE(1, 8); // encoding: int16 row delta
  out.writeUInt32LE(TERRAIN_SCALE, 12);
  out.writeUInt32LE(samplesPerSide, 16);
  out.writeUInt32LE(heights.length, 20);
  let offset = headerBytes;
  for (let z = 0; z < samplesPerSide; z += 1) {
    let prev = 0;
    for (let x = 0; x < samplesPerSide; x += 1) {
      const value = Math.round(heights[z * samplesPerSide + x] * TERRAIN_SCALE);
      expect(Number.isFinite(value), `non-finite height at row ${z} col ${x}`);
      const delta = value - prev;
      expect(
        delta >= -32768 && delta <= 32767,
        `row delta ${delta} at row ${z} col ${x} overflows int16`,
      );
      out.writeInt16LE(delta, offset);
      offset += 2;
      prev = value;
    }
  }
  return out;
}

function stripHeights(pkg) {
  expect(pkg && typeof pkg === 'object' && pkg.terrain, 'missing terrain package');
  const copy = { ...pkg, terrain: { ...pkg.terrain } };
  delete copy.terrain.heights;
  return copy;
}

function sourceOrder(source) {
  const instances = Array.isArray(source.instances)
    ? source.instances.map((inst) => ({ id: inst.id, prefab: inst.prefab }))
    : [];
  return { mapId: typeof source.id === 'string' ? source.id : '', instances };
}

function buildMap(mapId) {
  const bakedDir = path.join(sharedDir, 'maps', mapId, 'baked');
  const outDir = path.join(publicDir, 'maps', mapId);
  const render = JSON.parse(fs.readFileSync(path.join(bakedDir, 'render.json'), 'utf8'));
  const collision = JSON.parse(fs.readFileSync(path.join(bakedDir, 'collision.json'), 'utf8'));
  const source = JSON.parse(fs.readFileSync(path.join(sharedDir, 'maps', mapId, 'source.json'), 'utf8'));

  expect(render.terrain.samplesPerSide === collision.terrain.samplesPerSide, `${mapId} render/collision samples mismatch`);
  expect(render.terrain.heights.length > 0, `${mapId} missing render heights`);
  for (let i = 0; i < render.terrain.heights.length; i += 1) {
    expect(
      render.terrain.heights[i] === collision.terrain.heights[i],
      `${mapId} render/collision terrain differs at sample ${i}`,
    );
  }

  const terrainRaw = encodeTerrainBinary(render.terrain.heights, render.terrain.samplesPerSide);
  const terrainGz = zlib.gzipSync(terrainRaw, { level: 9 });
  const renderMeta = `${JSON.stringify(stripHeights(render))}\n`;
  const collisionMeta = `${JSON.stringify(stripHeights(collision))}\n`;
  const order = `${JSON.stringify(sourceOrder(source))}\n`;

  const changed = [];
  if (writeFileIfChanged(path.join(outDir, 'terrain.bin.gz'), terrainGz)) changed.push(`${mapId}/terrain.bin.gz`);
  if (writeFileIfChanged(path.join(outDir, 'render.meta.json'), renderMeta)) changed.push(`${mapId}/render.meta.json`);
  if (writeFileIfChanged(path.join(outDir, 'collision.meta.json'), collisionMeta)) changed.push(`${mapId}/collision.meta.json`);
  if (writeFileIfChanged(path.join(outDir, 'source.order.json'), order)) changed.push(`${mapId}/source.order.json`);
  return {
    mapId,
    terrainRawBytes: terrainRaw.length,
    terrainGzipBytes: terrainGz.length,
    renderMetaBytes: Buffer.byteLength(renderMeta),
    collisionMetaBytes: Buffer.byteLength(collisionMeta),
    changed,
  };
}

function buildModels() {
  const rawPath = path.join(sharedDir, 'models', 'baked', 'models.baked.json');
  const parsed = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
  const compact = Buffer.from(`${JSON.stringify(parsed)}\n`);
  const gz = zlib.gzipSync(compact, { level: 9 });
  const target = path.join(publicDir, 'models', 'models.baked.json.gz');
  const changed = writeFileIfChanged(target, gz) ? ['models/models.baked.json.gz'] : [];
  return {
    rawBytes: compact.length,
    gzipBytes: gz.length,
    changed,
  };
}

const args = process.argv.slice(2);
const report = {
  maps: MAPS.map(buildMap),
  models: buildModels(),
};
if (args.includes('--json')) {
  console.log(JSON.stringify(report));
} else {
  const changed = report.maps.flatMap((m) => m.changed).concat(report.models.changed);
  console.log(
    `client data built: ${MAPS.length} maps, models ${report.models.rawBytes}B -> ${report.models.gzipBytes}B gzip` +
      (changed.length ? ` (updated: ${changed.join(', ')})` : ' (up to date)'),
  );
}
