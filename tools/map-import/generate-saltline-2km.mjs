#!/usr/bin/env node
// Generates shared/maps/saltline-2km/source.json deterministically.
// Terrain height sampling mirrors server/internal/mapbake (hills generator).
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 2048;
const PLAYABLE = 1536;
const RESOLUTION = 2;
const RENDER_RESOLUTION = 4;
const SEED = 20261228;
const BASE_HEIGHT = 4;
const AMPLITUDE = 5;
const FREQUENCY = 0.0015;

const MASK64 = (1n << 64n) - 1n;
const C1 = 0x9e3779b97f4a7c15n;
const C2 = 0xc2b2ae3d27d4eb4fn;
const C3 = 0x165667b19e3779f9n;
const C4 = 0xbf58476d1ce4e5b9n;
const C5 = 0x94d049bb133111ebn;
const TWO53 = Number(1n << 53n);

function hashUnit(ix, iz, seed) {
  const x = BigInt.asUintN(64, BigInt(ix));
  const z = BigInt.asUintN(64, BigInt(iz));
  let h = (BigInt.asUintN(64, BigInt(seed)) ^
    BigInt.asUintN(64, x * C1) ^
    BigInt.asUintN(64, BigInt.asUintN(64, z * C2) + C3)) & MASK64;
  h = (h ^ (h >> 30n)) & MASK64;
  h = (h * C4) & MASK64;
  h = (h ^ (h >> 27n)) & MASK64;
  h = (h * C5) & MASK64;
  h = (h ^ (h >> 31n)) & MASK64;
  return Number(h >> 11n) / TWO53;
}

function smoothStep(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(x, z, seed) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smoothStep(x - x0);
  const fz = smoothStep(z - z0);
  const v00 = hashUnit(x0, z0, seed);
  const v10 = hashUnit(x0 + 1, z0, seed);
  const v01 = hashUnit(x0, z0 + 1, seed);
  const v11 = hashUnit(x0 + 1, z0 + 1, seed);
  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return (a + (b - a) * fz) * 2 - 1;
}

function round3(v) {
  const r = v < 0 ? -Math.floor(-v * 1000 + 0.5) / 1000 : Math.floor(v * 1000 + 0.5) / 1000;
  return r === 0 ? 0 : r;
}

function heightAt(x, z) {
  const v =
    0.6 * valueNoise(x * FREQUENCY, z * FREQUENCY, SEED) +
    0.3 * valueNoise(x * FREQUENCY * 2, z * FREQUENCY * 2, SEED + 101) +
    0.1 * valueNoise(x * FREQUENCY * 4, z * FREQUENCY * 4, SEED + 202);
  return round3(BASE_HEIGHT + AMPLITUDE * v);
}

const instances = [];
function add(id, prefab, x, z, yawDeg = 0) {
  instances.push({
    id,
    prefab,
    position: [x, heightAt(x, z), z],
    yawDeg,
  });
}

function cluster(prefix, cx, cz, variant) {
  // Each point gets a distinct landmark plus shared repeated props (trees,
  // barriers, crates) to exercise chunk batching and InstancedMesh.
  if (variant === 'harbor') {
    add(`${prefix}-warehouse`, 'warehouse-24x8x16', cx + 46, cz - 34, 90);
    add(`${prefix}-house`, 'house-12x5x10', cx - 48, cz + 36, 0);
    add(`${prefix}-bunker`, 'bunker-10x3.5x8', cx + 8, cz + 18, 0);
    add(`${prefix}-container-1`, 'container-6x2.6x2.5', cx - 16, cz - 42, 0);
    add(`${prefix}-container-2`, 'container-6x2.6x2.5', cx - 16, cz - 48, 0);
    add(`${prefix}-tower`, 'watchtower-4x9x4', cx + 62, cz + 44, 0);
  } else if (variant === 'quarry') {
    add(`${prefix}-house-1`, 'house-12x5x10', cx - 44, cz - 28, 90);
    add(`${prefix}-house-2`, 'house-12x5x10', cx + 44, cz + 30, 0);
    add(`${prefix}-bunker-1`, 'bunker-10x3.5x8', cx - 8, cz + 12, 90);
    add(`${prefix}-bunker-2`, 'bunker-10x3.5x8', cx + 18, cz - 20, 0);
    add(`${prefix}-container-1`, 'container-6x2.6x2.5', cx + 48, cz - 34, 90);
  } else if (variant === 'crossroads') {
    add(`${prefix}-warehouse`, 'warehouse-24x8x16', cx - 46, cz + 38, 0);
    add(`${prefix}-house`, 'house-12x5x10', cx + 42, cz - 34, 90);
    add(`${prefix}-tower`, 'watchtower-4x9x4', cx - 46, cz - 42, 0);
    add(`${prefix}-bunker`, 'bunker-10x3.5x8', cx + 12, cz + 10, 0);
    add(`${prefix}-container-1`, 'container-6x2.6x2.5', cx + 28, cz + 34, 0);
    add(`${prefix}-container-2`, 'container-6x2.6x2.5', cx + 28, cz + 40, 0);
  } else if (variant === 'ridge') {
    add(`${prefix}-house-1`, 'house-12x5x10', cx - 38, cz + 26, 0);
    add(`${prefix}-house-2`, 'house-12x5x10', cx + 40, cz - 24, 90);
    add(`${prefix}-tower-1`, 'watchtower-4x9x4', cx - 34, cz - 38, 0);
    add(`${prefix}-bunker`, 'bunker-10x3.5x8', cx + 4, cz + 16, 0);
    add(`${prefix}-container-1`, 'container-6x2.6x2.5', cx + 44, cz + 36, 0);
  } else if (variant === 'airfield') {
    add(`${prefix}-warehouse-1`, 'warehouse-24x8x16', cx - 34, cz - 40, 90);
    add(`${prefix}-warehouse-2`, 'warehouse-24x8x16', cx + 42, cz + 34, 0);
    add(`${prefix}-tower-1`, 'watchtower-4x9x4', cx + 66, cz - 38, 0);
    add(`${prefix}-tower-2`, 'watchtower-4x9x4', cx + 70, cz - 46, 0);
    add(`${prefix}-bunker-1`, 'bunker-10x3.5x8', cx, cz + 12, 0);
    add(`${prefix}-bunker-2`, 'bunker-10x3.5x8', cx - 4, cz - 16, 90);
  }

  for (let i = 0; i < 4; i += 1) {
    const angle = (i * Math.PI) / 2 + 0.35;
    add(
      `${prefix}-barrier-${i + 1}`,
      'barrier-4x1.2x1',
      Math.round(cx + Math.cos(angle) * 26),
      Math.round(cz + Math.sin(angle) * 26),
      i % 2 === 0 ? 0 : 90,
    );
  }
  for (let i = 0; i < 3; i += 1) {
    const angle = (i * Math.PI * 2) / 3 + 0.6;
    add(
      `${prefix}-crate-${i + 1}`,
      'crate-3x1.5x3',
      Math.round(cx + Math.cos(angle) * 34),
      Math.round(cz + Math.sin(angle) * 34),
      (i * 30) % 360,
    );
  }
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI * 2) / 8 + 0.2;
    const radius = 58 + (i % 3) * 11;
    add(
      `${prefix}-tree-${i + 1}`,
      'tree-pine',
      Math.round(cx + Math.cos(angle) * radius),
      Math.round(cz + Math.sin(angle) * radius),
      i * 17,
    );
  }
}

function base(prefix, sx) {
  add(`${prefix}-warehouse`, 'warehouse-24x8x16', sx * 655, 235, sx < 0 ? 90 : 90);
  add(`${prefix}-house`, 'house-12x5x10', sx * 600, 285, 0);
  add(`${prefix}-bunker-1`, 'bunker-10x3.5x8', sx * 585, -235, 0);
  add(`${prefix}-bunker-2`, 'bunker-10x3.5x8', sx * 620, -270, 90);
  add(`${prefix}-tower-1`, 'watchtower-4x9x4', sx * 700, -230, 0);
  add(`${prefix}-tower-2`, 'watchtower-4x9x4', sx * 700, -238, 0);
  add(`${prefix}-container-1`, 'container-6x2.6x2.5', sx * 520, 150, 0);
  add(`${prefix}-container-2`, 'container-6x2.6x2.5', sx * 520, 144, 0);
  add(`${prefix}-container-3`, 'container-6x2.6x2.5', sx * 520, 138, 0);
  for (let i = 0; i < 4; i += 1) {
    add(`${prefix}-barrier-${i + 1}`, 'barrier-4x1.2x1', sx * 470, -90 + i * 60, 90);
  }
  for (let i = 0; i < 4; i += 1) {
    add(`${prefix}-crate-${i + 1}`, 'crate-3x1.5x3', sx * 560, 60 + i * 22, i * 25);
  }
  for (let i = 0; i < 9; i += 1) {
    const angle = (i * Math.PI * 2) / 9;
    const radius = 130 + (i % 2) * 18;
    add(
      `${prefix}-tree-${i + 1}`,
      'tree-pine',
      Math.round(sx * 640 + Math.cos(angle) * radius),
      Math.round(Math.sin(angle) * radius),
      i * 31,
    );
  }
}

// Spawn zones at the two ends of the playable area (east/west).
const bluePoints = [
  [-700, -90], [-680, -45], [-660, 0], [-640, 45], [-620, 90], [-700, 90], [-620, -90], [-580, 0],
].map(([x, z]) => [x, heightAt(x, z), z]);
const redPoints = bluePoints.map(([x, y, z]) => [-x, y, z]);

const controlPoints = [
  { id: 'A', name: 'Harbor', position: [-500, heightAt(-500, -420), -420], radius: 70, initialOwner: 'blue' },
  { id: 'B', name: 'Quarry', position: [-120, heightAt(-120, 120), 120], radius: 65, initialOwner: 'neutral' },
  { id: 'C', name: 'Crossroads', position: [220, heightAt(220, -220), -220], radius: 70, initialOwner: 'neutral' },
  { id: 'D', name: 'Ridge', position: [-300, heightAt(-300, 480), 480], radius: 75, initialOwner: 'neutral' },
  { id: 'E', name: 'Airfield', position: [480, heightAt(480, 420), 420], radius: 80, initialOwner: 'red' },
];

base('blue-base', -1);
base('red-base', 1);
cluster('cp-a', -500, -420, 'harbor');
cluster('cp-b', -120, 120, 'quarry');
cluster('cp-c', 220, -220, 'crossroads');
cluster('cp-d', -300, 480, 'ridge');
cluster('cp-e', 480, 420, 'airfield');

const vehicleSpawns = [
  { id: 'blue-apc-1', team: 'blue', vehicle: 'apc', position: [-640, heightAt(-640, -150), -150], yawDeg: 90, cooldownSeconds: 120 },
  { id: 'blue-apc-2', team: 'blue', vehicle: 'apc', position: [-640, heightAt(-640, 150), 150], yawDeg: 90, cooldownSeconds: 120 },
  { id: 'blue-truck-1', team: 'blue', vehicle: 'truck', position: [-705, heightAt(-705, 0), 0], yawDeg: 90, cooldownSeconds: 180 },
  { id: 'blue-heli-1', team: 'blue', vehicle: 'helicopter', position: [-560, heightAt(-560, 0), 0], yawDeg: 90, cooldownSeconds: 240 },
  { id: 'red-apc-1', team: 'red', vehicle: 'apc', position: [640, heightAt(640, -150), -150], yawDeg: 270, cooldownSeconds: 120 },
  { id: 'red-apc-2', team: 'red', vehicle: 'apc', position: [640, heightAt(640, 150), 150], yawDeg: 270, cooldownSeconds: 120 },
  { id: 'red-truck-1', team: 'red', vehicle: 'truck', position: [705, heightAt(705, 0), 0], yawDeg: 270, cooldownSeconds: 180 },
  { id: 'red-heli-1', team: 'red', vehicle: 'helicopter', position: [560, heightAt(560, 0), 0], yawDeg: 270, cooldownSeconds: 240 },
];

const source = {
  formatVersion: 1,
  id: 'saltline-2km',
  name: 'Saltline 2km',
  description:
    'Official 128v128 (256-player) Conquest map: 2048m terrain, 1536m playable area, 5 control points, two end spawn zones, vehicles and destructible prefab clusters.',
  terrain: {
    size: SIZE,
    playableSize: PLAYABLE,
    resolution: RESOLUTION,
    renderResolution: RENDER_RESOLUTION,
    heightmap: {
      kind: 'procedural',
      generator: 'hills',
      seed: SEED,
      baseHeight: BASE_HEIGHT,
      amplitude: AMPLITUDE,
      frequency: FREQUENCY,
    },
  },
  prefabLibrary: '../prefabs-2km.json',
  instances,
  controlPoints,
  spawnZones: [
    {
      id: 'blue-spawn',
      team: 'blue',
      min: [-716, 0, -104],
      max: [-566, 24, 104],
      points: bluePoints,
    },
    {
      id: 'red-spawn',
      team: 'red',
      min: [566, 0, -104],
      max: [716, 24, 104],
      points: redPoints,
    },
  ],
  vehicleSpawns,
};

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../../shared/maps/saltline-2km/source.json');
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(source, null, 2)}\n`);
console.log(`wrote ${outPath}: ${instances.length} instances, ${controlPoints.length} control points`);
