#!/usr/bin/env node
// Generates shared/maps/golden-frontline/source.json deterministically.
// Compact high-density frontline for the 2-minute golden path: 1024m terrain
// (distant hills/backdrop), 400m playable combat area, close spawns (~40-45m
// from the central contested crossing), three control points and dense cover.
// Terrain height sampling mirrors server/internal/mapbake (hills generator).
import { writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const PLAYABLE = 400;
const RESOLUTION = 2;
const RENDER_RESOLUTION = 4;
const SEED = 20261230;
const BASE_HEIGHT = 3;
const AMPLITUDE = 4;
const FREQUENCY = 0.012;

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

const prefabLib = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../shared/maps/prefabs-2km.json'), 'utf8'),
);
const prefabDefs = new Map(prefabLib.prefabs.map((p) => [p.id, p]));
const footprints = [];

function prefabBoundsXZ(prefabId, x, z, yawDeg) {
  const def = prefabDefs.get(prefabId);
  if (!def) throw new Error(`unknown prefab ${prefabId}`);
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const part of def.parts) {
    for (const bx of [part.localBox.min[0], part.localBox.max[0]]) {
      for (const bz of [part.localBox.min[2], part.localBox.max[2]]) {
        const wx = x + bx * c + bz * s;
        const wz = z - bx * s + bz * c;
        minX = Math.min(minX, wx); maxX = Math.max(maxX, wx);
        minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz);
      }
    }
  }
  return { minX, maxX, minZ, maxZ };
}

function overlaps(a, b, margin = 0) {
  return (
    a.minX < b.maxX + margin && a.maxX > b.minX - margin &&
    a.minZ < b.maxZ + margin && a.maxZ > b.minZ - margin
  );
}

const instances = [];
function add(id, prefab, x, z, yawDeg = 0) {
  const yaw = ((yawDeg % 360) + 360) % 360;
  const bounds = prefabBoundsXZ(prefab, x, z, yaw);
  if (prefab === 'tree-pine') {
    // Keep decorative trees out of buildings/other props and clear of the
    // spawn/lane sightline corridor so the first view opens onto the battlefield.
    if (footprints.some((f) => overlaps(bounds, f.bounds, 0.8))) return;
    if (Math.abs(z) < 20 && Math.abs(x) < 58) return;
    if (Math.abs(x) >= 52 && Math.abs(x) <= 74 && Math.abs(z) <= 20) return;
  }
  instances.push({
    id,
    prefab,
    position: [round3(x), heightAt(x, z), round3(z)],
    yawDeg: yaw,
  });
  footprints.push({ id, bounds, prefab });
}

// Mirror an instance layout across the Y axis (x -> -x, yaw -> -yaw).
function addMirrored(id, prefab, x, z, yawDeg = 0) {
  add(`${id}-w`, prefab, -Math.abs(x), z, yawDeg);
  add(`${id}-e`, prefab, Math.abs(x), z, -yawDeg);
}

// --- Mid corridor cover between spawns and the central crossing (A) -------
// Spawn zones stay clear: |x| in [56,70], |z| <= 16.
addMirrored('lane-barrier-near', 'barrier-4x1.2x1', 47, 7, 90);
addMirrored('lane-barrier-far', 'barrier-4x1.2x1', 47, -7, 90);
addMirrored('lane-crate-1', 'crate-3x1.5x3', 53, 13, 25);
addMirrored('lane-crate-2', 'crate-3x1.5x3', 53, -13, -15);
addMirrored('lane-sandbag-1', 'barrier-4x1.2x1', 31, 12, 20);
addMirrored('lane-sandbag-2', 'barrier-4x1.2x1', 31, -12, -20);
addMirrored('lane-container', 'container-6x2.6x2.5', 29, -19, 90);
// Spawn-to-A approach: staggered cover + checkpoint gate so the first-person
// spawn view frames the contested crossing. The centre lane |z| <= 11 at the
// spawn fan stays open for bots/players sprinting straight to A.
addMirrored('lane-approach-barrier-n', 'barrier-4x1.2x1', 38, 16, 90);
addMirrored('lane-approach-barrier-s', 'barrier-4x1.2x1', 38, -16, 90);
addMirrored('lane-approach-crate-n', 'crate-3x1.5x3', 33, 18, 15);
addMirrored('lane-approach-crate-s', 'crate-3x1.5x3', 33, -18, -15);
addMirrored('lane-gate-post-n', 'pillar-2x3x2', 35.5, 14, 0);
addMirrored('lane-gate-post-s', 'pillar-2x3x2', 35.5, -14, 0);
// Secondary container pair behind the lane cover (safe NW/SE of A).
// Spawn flanks: container stacks/crates just off the spawn strip so turning
// left/right also shows battlefield depth rather than bare grass.
addMirrored('spawn-flank-container-n', 'container-6x2.6x2.5', 44, 20, 0);
addMirrored('spawn-flank-container-s', 'container-6x2.6x2.5', 44, -20, 0);
addMirrored('spawn-flank-crate-n', 'crate-3x1.5x3', 48, 15, 20);
addMirrored('spawn-flank-crate-s', 'crate-3x1.5x3', 48, -15, -20);
// A compound second-ring crates.

// --- Central point A: dense multi-layer compound around (0, 0, r=26) ------
add('a-bunker-nw', 'bunker-10x3.5x8', -17, -18, 0);
add('a-bunker-ne', 'bunker-10x3.5x8', 17, -18, 0);
add('a-bunker-sw', 'bunker-10x3.5x8', -17, 18, 0);
add('a-bunker-se', 'bunker-10x3.5x8', 17, 18, 0);
add('a-container-nw', 'container-6x2.6x2.5', -11, -8, 0);
add('a-container-ne', 'container-6x2.6x2.5', 11, -8, 90);
add('a-container-sw', 'container-6x2.6x2.5', -11, 8, 90);
add('a-container-se', 'container-6x2.6x2.5', 11, 8, 0);
add('a-barrier-n', 'barrier-4x1.2x1', 0, -14, 0);
add('a-barrier-s', 'barrier-4x1.2x1', 0, 14, 0);
add('a-barrier-w', 'barrier-4x1.2x1', -15, 0, 90);
add('a-barrier-e', 'barrier-4x1.2x1', 15, 0, 90);
add('a-crate-nw', 'crate-3x1.5x3', -5, -11, 15);
add('a-crate-se', 'crate-3x1.5x3', 5, 11, -12);
add('a-crate-ne', 'crate-3x1.5x3', 8, -17, 30);
add('a-crate-sw', 'crate-3x1.5x3', -8, 17, -30);
// Landmark buildings framing the crossing (keep the x-axis lane readable).
add('a-warehouse-nw', 'warehouse-24x8x16', -58, -42, 90);
add('a-warehouse-se', 'warehouse-24x8x16', 58, 42, 90);
add('a-house-sw', 'house-12x5x10', -38, 34, 0);
add('a-house-ne', 'house-12x5x10', 38, -34, 0);
add('a-tower-nw', 'watchtower-4x9x4', -25, -41, 0);
add('a-tower-se', 'watchtower-4x9x4', 25, 41, 0);
add('a-pillar-1', 'pillar-2x3x2', -22, -8, 0);
add('a-pillar-2', 'pillar-2x3x2', 22, 8, 0);
// V3 town street walls: two rows of 2-storey houses flank the main lane and
// enclose the A compound / street corridor (keeps the centre lane |z|<18 and
// spawn strips clear for the golden sprint path). Decorative pines that would
// intersect a new house are dropped.
function distToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function addTown(id, prefab, x, z, yawDeg = 0) {
  const yaw = ((yawDeg % 360) + 360) % 360;
  const bounds = prefabBoundsXZ(prefab, x, z, yaw);
  // Keep spawn strips and the A/B/C lanes walkable: no new town block may
  // intrude on the spawn yard, the central point, or the diagonal lanes to B/C.
  const spawnHit = (sx) => bounds.maxX > sx - 8 && bounds.minX < sx + 8 && bounds.maxZ > -14 && bounds.minZ < 14;
  if (spawnHit(-42) || spawnHit(42)) return false;
  // A center + B/C center reservations.
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;
  if (Math.hypot(cx, cz) < 15) return false;
  if (Math.hypot(cx + 95, cz + 55) < 22 || Math.hypot(cx - 95, cz - 55) < 22) return false;
  // Keep the diagonal push lanes A -> B / A -> C open (sampled corners + center).
  for (const [px, pz] of [[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.minX, bounds.maxZ], [bounds.maxX, bounds.maxZ], [cx, cz]]) {
    if (distToSegment(px, pz, 0, 0, -95, -55) < 9.5) return false;
    if (distToSegment(px, pz, 0, 0, 95, 55) < 9.5) return false;
  }
  if (footprints.some((f) => f.prefab !== 'tree-pine' && overlaps(bounds, f.bounds, 1.0))) return false;
  for (let i = instances.length - 1; i >= 0; i -= 1) {
    const inst = instances[i];
    if (inst.prefab !== 'tree-pine') continue;
    const ib = prefabBoundsXZ(inst.prefab, inst.position[0], inst.position[2], inst.yawDeg);
    if (overlaps(bounds, ib, 0.8)) {
      instances.splice(i, 1);
      const fi = footprints.findIndex((f) => f.id === inst.id);
      if (fi >= 0) footprints.splice(fi, 1);
    }
  }
  add(id, prefab, x, z, yaw);
  return true;
}
// First street row hugging the main lane (front walls ~14m from the centre).
for (const [side, yaw] of [['n', 0], ['s', 180]]) {
  const sz = side === 'n' ? -1 : 1;
  for (const tx of [-82, -69, -56, -43, -30, 30, 43, 56, 69, 82]) {
    addTown(`town-house-${side}-${Math.abs(tx)}${tx < 0 ? 'w' : 'e'}`, 'house-12x5x10', tx, sz * 19, yaw);
  }
  for (const tx of [-74, -58, -44, 26, 42, 58, 74]) {
    addTown(`town-house2-${side}-${Math.abs(tx)}${tx < 0 ? 'w' : 'e'}`, 'house-12x5x10', tx, sz * 27, yaw);
  }
}
for (const sx of [-1, 1]) {
  for (const sz of [-1, 1]) {
    addTown(`town-end-${sx < 0 ? 'w' : 'e'}-${sz < 0 ? 'n' : 's'}`, 'house-12x5x10', sx * 80, sz * 12, sx < 0 ? 90 : 270);
  }
}
// Dense contiguous town blocks behind the street rows (2-4 storey townhouses,
// shopfronts and courtyard blocks), avoiding warehouses/roads/spawn yards.
let townCounter = 0;
for (const rowZ of [39, 52, 65, 78, 90]) {
  for (let xi = -82; xi <= 82; xi += 13) {
    if (Math.abs(xi) < 12) continue;
    for (const sz of [-1, 1]) {
      const z = sz * rowZ;
      for (const yaw of [sz < 0 ? 0 : 180]) {
        if (addTown(`town-block-${townCounter++}`, 'house-12x5x10', xi, z, yaw)) break;
      }
    }
  }
}
// East/west blocks march toward the B/C yards (columns along the side lanes).
for (const colX of [93, 106, 119]) {
  for (let zi = -84; zi <= 84; zi += 13) {
    if (Math.abs(zi) < 17) continue;
    for (const sx of [-1, 1]) {
      addTown(`town-side-${townCounter++}`, 'house-12x5x10', sx * colX, zi, sx < 0 ? 90 : 270);
    }
  }
}
// Industrial halls / depots on the outer town edge to vary the skyline.
for (const rowZ of [-102, 102]) {
  for (let xi = -80; xi <= 80; xi += 29) {
    addTown(`town-depot-${townCounter++}`, 'warehouse-24x8x16', xi, rowZ, rowZ < 0 ? 0 : 180);
  }
}
for (const bx of [-134, 134]) {
  for (let zi = -78; zi <= 78; zi += 26) {
    if (Math.abs(zi) < 16) continue;
    addTown(`town-depot-side-${townCounter++}`, 'warehouse-24x8x16', bx, zi, bx < 0 ? 90 : 270);
  }
}
// Town infill houses behind the warehouses thicken the skyline.
addTown('town-infill-nw', 'house-12x5x10', -42, -58, 0);
addTown('town-infill-se', 'house-12x5x10', 42, 58, 180);
addTown('town-infill-ne', 'house-12x5x10', 46, -62, 0);
addTown('town-infill-sw', 'house-12x5x10', -46, 62, 180);
addTown('town-infill-n2', 'house-12x5x10', 0, -64, 0);
addTown('town-infill-s2', 'house-12x5x10', 0, 64, 180);

// Trees ringing the compound.
for (let i = 0; i < 10; i += 1) {
  const angle = (i * Math.PI * 2) / 10 + 0.25;
  const radius = 45 + (i % 2) * 4;
  add(
    `a-tree-${i + 1}`,
    'tree-pine',
    Math.round(Math.cos(angle) * radius),
    Math.round(Math.sin(angle) * radius),
    i * 23,
  );
}

// Lane-flank tree belts (outside the spawn sightline corridor) add depth
// behind the approach cover and soften building silhouettes.
for (const [tx, tz, tyaw] of [
  [-62, -26, 12], [-66, -14, 80], [-60, 24, 170], [-50, -30, 230],
  [62, 26, 200], [66, 14, 280], [60, -24, 350], [50, 30, 50],
  [-30, -46, 30], [30, 46, 210], [-44, 48, 110], [44, -48, 290],
  [-48, 22, 40], [-44, -24, 130], [-56, 26, 220], [48, -22, 310],
  [44, 24, 75], [56, -26, 160], [-32, 34, 15], [32, -34, 195],
]) {
  add(`lane-tree-${Math.abs(tx)}-${tz}`, 'tree-pine', tx, tz, tyaw);
}

// --- Blue / Red base yards around B (-95, 0) and C (95, 0) ----------------
// Buildings sit behind/off the spawn strip so spawn points stay walkable.
for (const [side, sx] of [['blue', -1], ['red', 1]]) {
  const tag = `${side}-yard`;
  // warehouse behind the yard
  add(`${tag}-warehouse-n`, 'warehouse-24x8x16', sx * 116, -34, 90);
  add(`${tag}-warehouse-s`, 'warehouse-24x8x16', sx * 116, 34, 90);
  add(`${tag}-house-n`, 'house-12x5x10', sx * 96, -30, 0);
  add(`${tag}-house-s`, 'house-12x5x10', sx * 96, 30, 0);
  add(`${tag}-bunker-n`, 'bunker-10x3.5x8', sx * 82, -28, 90);
  add(`${tag}-bunker-s`, 'bunker-10x3.5x8', sx * 82, 28, 90);
  add(`${tag}-tower-n`, 'watchtower-4x9x4', sx * 72, -24, 0);
  add(`${tag}-tower-s`, 'watchtower-4x9x4', sx * 72, 24, 0);
  add(`${tag}-container-1`, 'container-6x2.6x2.5', sx * 91, 17, 0);
  add(`${tag}-container-2`, 'container-6x2.6x2.5', sx * 91, 20.5, 0);
  add(`${tag}-container-3`, 'container-6x2.6x2.5', sx * 91, -17, 0);
  add(`${tag}-barrier-1`, 'barrier-4x1.2x1', sx * 72, -13, 90);
  add(`${tag}-barrier-2`, 'barrier-4x1.2x1', sx * 72, 13, 90);
  add(`${tag}-crate-1`, 'crate-3x1.5x3', sx * 74, -18, 20);
  add(`${tag}-crate-2`, 'crate-3x1.5x3', sx * 74, 18, -20);
  add(`${tag}-pillar-1`, 'pillar-2x3x2', sx * 90, -12, 0);
  add(`${tag}-pillar-2`, 'pillar-2x3x2', sx * 90, 12, 0);
  // outer tree belt behind the base
  for (let i = 0; i < 7; i += 1) {
    const z = Math.round((i - 3) * 12);
    add(`${tag}-tree-${i + 1}`, 'tree-pine', sx * (144 + (i % 2) * 9), z, i * 29);
  }
}

// --- North and south flank compounds for bots/players who push side lanes -
add('north-house-w', 'house-12x5x10', -26, -112, 0);
add('north-house-e', 'house-12x5x10', 26, -112, 0);
add('north-bunker', 'bunker-10x3.5x8', 0, -124, 0);
add('north-container-1', 'container-6x2.6x2.5', -16, -134, 90);
add('north-container-2', 'container-6x2.6x2.5', 16, -134, 90);
add('north-tower', 'watchtower-4x9x4', 44, -126, 0);
add('north-house-small', 'house-12x5x10', -58, -88, 90);
add('north-bunker-west', 'bunker-10x3.5x8', 58, -92, 90);
add('north-barrier-1', 'barrier-4x1.2x1', 0, -96, 0);
add('north-barrier-2', 'barrier-4x1.2x1', -9, -101, 60);
add('north-barrier-3', 'barrier-4x1.2x1', 9, -101, -60);
add('north-crate-1', 'crate-3x1.5x3', -32, -98, 20);
add('north-crate-2', 'crate-3x1.5x3', 32, -98, -20);

add('south-warehouse', 'warehouse-24x8x16', 0, 124, 0);
add('south-house-w', 'house-12x5x10', -36, 108, 90);
add('south-house-e', 'house-12x5x10', 36, 108, 90);
add('south-bunker', 'bunker-10x3.5x8', 0, 100, 0);
add('south-tower', 'watchtower-4x9x4', -46, 124, 0);
add('south-container-1', 'container-6x2.6x2.5', 30, 92, 0);
add('south-container-2', 'container-6x2.6x2.5', -58, 86, 90);
add('south-bunker-west', 'bunker-10x3.5x8', 58, 88, 90);
add('south-barrier-1', 'barrier-4x1.2x1', 0, 82, 0);
add('south-barrier-2', 'barrier-4x1.2x1', -10, 88, 40);
add('south-barrier-3', 'barrier-4x1.2x1', 10, 88, -40);
add('south-crate-1', 'crate-3x1.5x3', -34, 92, 25);
add('south-crate-2', 'crate-3x1.5x3', 36, 96, -25);

// --- Outer landmark ruins / tree lines on the east-west flanks ------------
addMirrored('flank-ruin-house', 'house-12x5x10', 152, 54, 90);
addMirrored('flank-ruin-bunker', 'bunker-10x3.5x8', 164, -34, 0);
addMirrored('flank-container-1', 'container-6x2.6x2.5', 146, -74, 90);
addMirrored('flank-container-2', 'container-6x2.6x2.5', 146, -87, 90);
addMirrored('flank-tower', 'watchtower-4x9x4', 128, 78, 0);
addMirrored('flank-barrier-1', 'barrier-4x1.2x1', 138, 8, 45);
addMirrored('flank-barrier-2', 'barrier-4x1.2x1', 138, -12, -45);
addMirrored('flank-crate-1', 'crate-3x1.5x3', 150, 22, 15);
for (let zi = -160; zi <= 160; zi += 32) {
  const jitter = ((zi / 32) % 2) * 14;
  addMirrored(`perimeter-tree-w-${zi}`, 'tree-pine', 176 - jitter, zi, zi * 3);
}
for (let xi = -150; xi <= 150; xi += 50) {
  add(`perimeter-tree-n-${xi}`, 'tree-pine', xi, -176 + ((xi / 50) % 2) * 10, xi);
  add(`perimeter-tree-s-${xi}`, 'tree-pine', xi, 176 - ((xi / 50) % 2) * 10, -xi);
}

// Spawn points: close (~58-70m) to the central point A and facing the map center.
const bluePoints = [
  [-44, -10], [-42, -4], [-42, 4], [-44, 10],
  [-40, 0], [-39, -8], [-39, 8], [-43, -12],
].map(([x, z]) => [x, heightAt(x, z), z]);
const redPoints = bluePoints.map(([x, y, z]) => [-x, y, z]);

// Flank points sit off the central spawn-to-spawn axis so bots pushing B/C
// flank around the spawns instead of running straight through them.
add('b-barrier-1', 'barrier-4x1.2x1', -86, -48, 45);
add('b-barrier-2', 'barrier-4x1.2x1', -101, -46, -45);
add('b-crate-1', 'crate-3x1.5x3', -98, -62, 20);
add('b-crate-2', 'crate-3x1.5x3', -84, -60, -20);
add('b-container-1', 'container-6x2.6x2.5', -112, -58, 90);
add('c-barrier-1', 'barrier-4x1.2x1', 86, 48, -45);
add('c-barrier-2', 'barrier-4x1.2x1', 101, 46, 45);
add('c-crate-1', 'crate-3x1.5x3', 98, 62, -20);
add('c-crate-2', 'crate-3x1.5x3', 84, 60, 20);
add('c-container-1', 'container-6x2.6x2.5', 112, 58, 90);

const controlPoints = [
  { id: 'A', name: 'Crossing', position: [0, heightAt(0, 0), 0], radius: 36, initialOwner: 'neutral' },
  { id: 'B', name: 'West Yard', position: [-95, heightAt(-95, -55), -55], radius: 18, initialOwner: 'blue' },
  { id: 'C', name: 'East Yard', position: [95, heightAt(95, 55), 55], radius: 18, initialOwner: 'red' },
];

const source = {
  formatVersion: 1,
  id: 'golden-frontline',
  name: 'Golden Frontline',
  description:
    'Compact 2-minute golden-path battlefield: 1024m terrain with 400m playable combat zone, close spawns (~40-45m from the central Crossing), three control points and dense multi-layer cover (warehouses, houses, bunkers, containers, barriers, crates, watchtowers, trees). Spawns face the contested Crossing through a team gate/banner and staggered approach cover; warehouses and towers frame the crossing instead of walling off the spawn view.',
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
      min: [-45, 0, -12],
      max: [-39, 12, 12],
      points: bluePoints,
    },
    {
      id: 'red-spawn',
      team: 'red',
      min: [39, 0, -12],
      max: [45, 12, 12],
      points: redPoints,
    },
  ],
  vehicleSpawns: [],
};

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../../shared/maps/golden-frontline/source.json');
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(source, null, 2)}\n`);
console.log(`wrote ${outPath}: ${instances.length} instances, ${controlPoints.length} control points`);
