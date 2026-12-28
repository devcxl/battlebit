#!/usr/bin/env node
/**
 * Convert legacy/src/config/world.ts (400m single-player layout) into the
 * unified map source format at shared/maps/training-400m/source.json.
 *
 * Usage: node tools/map-import/convert-legacy-world.mjs [--out <source.json>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const legacyWorldPath = path.join(repoRoot, 'legacy/src/config/world.ts');
const defaultOut = path.join(repoRoot, 'shared/maps/training-400m/source.json');

function parseArgs(argv) {
  let out = defaultOut;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      out = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  return { out };
}

function loadLegacyLayout() {
  const raw = readFileSync(legacyWorldPath, 'utf8');
  const js = raw
    .replace(/^import[\s\S]*?;\s*$/m, '')
    .replace(/export interface[\s\S]*?\n}/g, '')
    .replace(/export const WORLD_LAYOUT\s*:\s*WorldLayout\s*=/, 'const WORLD_LAYOUT =')
    .replace(/export\s+/g, '');
  const vec3 = (x, y, z) => ({ x, y, z });
  const aabb = (min, max) => ({ min, max });
  const fn = new Function('vec3', 'aabb', `${js}\nreturn WORLD_LAYOUT;`);
  return fn(vec3, aabb);
}

const round = (v) => Math.round(v * 1000) / 1000;

const prefabBySize = {
  '4x2x8': 'center-cover-4x2x8',
  '40x4x2': 'wall-40x4x2',
  '2x4x40': 'wall-2x4x40',
  '16x5x15': 'building-16x5x15',
  '10x2x20': 'platform-10x2x20',
  '4x0.5x4': 'stairs-step-4x0.5x4',
  '2x3x2': 'pillar-2x3x2',
};
const destructiblePrefabBySize = {
  '8x2x4': 'center-cover-8x2x4',
  '3x1.5x3': 'crate-3x1.5x3',
};

function convert(layout) {
  const instances = layout.boxes.map((box) => {
    const w = round(box.aabb.max.x - box.aabb.min.x);
    const h = round(box.aabb.max.y - box.aabb.min.y);
    const d = round(box.aabb.max.z - box.aabb.min.z);
    const key = `${w}x${h}x${d}`;
    const prefab = box.destructible ? destructiblePrefabBySize[key] : prefabBySize[key];
    if (!prefab) {
      throw new Error(`No prefab mapping for ${box.id} (${key}, destructible=${box.destructible})`);
    }
    return {
      id: box.id,
      prefab,
      position: [
        round((box.aabb.min.x + box.aabb.max.x) / 2),
        round(box.aabb.min.y),
        round((box.aabb.min.z + box.aabb.max.z) / 2),
      ],
      yawDeg: 0,
    };
  });

  const controlPoints = layout.controlPoints.map((p, i) => {
    const id = String.fromCharCode(65 + i); // A, B, C...
    return { id, name: id, position: [p.x, p.y, p.z], radius: 18 };
  });

  const byTeam = new Map();
  for (const sp of layout.spawnPoints) {
    if (!byTeam.has(sp.team)) byTeam.set(sp.team, []);
    byTeam.get(sp.team).push(sp.pos);
  }
  const spawnZones = [...byTeam.entries()].map(([team, points]) => {
    const margin = 10;
    const min = [
      Math.max(-layout.size / 2, Math.min(...points.map((p) => p.x)) - margin),
      0,
      Math.max(-layout.size / 2, Math.min(...points.map((p) => p.z)) - margin),
    ];
    const max = [
      Math.min(layout.size / 2, Math.max(...points.map((p) => p.x)) + margin),
      0,
      Math.min(layout.size / 2, Math.max(...points.map((p) => p.z)) + margin),
    ];
    return {
      id: `${team}-spawn`,
      team,
      min,
      max,
      points: points.map((p) => [p.x, p.y, p.z]),
    };
  });

  return {
    formatVersion: 1,
    id: 'training-400m',
    name: 'Legacy 400m Training Map',
    description: 'Converted from legacy/src/config/world.ts; used as <=32-player debug room and first renderer scene.',
    terrain: {
      size: layout.size,
      playableSize: layout.size,
      resolution: 2,
      heightmap: {
        kind: 'procedural',
        generator: 'flat',
        seed: 1337,
        baseHeight: 0,
        amplitude: 0,
      },
    },
    prefabLibrary: '../prefabs.json',
    instances,
    controlPoints,
    spawnZones,
    vehicleSpawns: [],
  };
}

const { out } = parseArgs(process.argv.slice(2));
const layout = loadLegacyLayout();
const source = convert(layout);
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(source, null, 2)}\n`);
console.log(`Wrote ${path.relative(repoRoot, out)}: ${source.instances.length} instances, ${source.controlPoints.length} control points, ${source.spawnZones.length} spawn zones`);
