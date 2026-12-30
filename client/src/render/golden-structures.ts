import * as THREE from 'three';
import { goldenPartTint, hexToLinearRgb } from './golden-tint';
import { sampleHeight, type RenderPackage } from './world-package';

/**
 * Procedural military-outpost dressing for golden-frontline structures.
 *
 * The shared prefab library frames buildings with flat collision boxes; this
 * module adds purely visual facade/building detail (pitched roofs, parapets,
 * windows, doors, awnings, pipes, vents, corrugated container ribs, tower
 * braces/ladders, bunker firing slits, signage and spawn gate banners) on top
 * of those boxes. Everything is merged into a handful of vertex-colored
 * meshes (matte / metal / glass / signs) so the whole map costs 4 draw calls,
 * works on every quality tier (including low) and never changes collision.
 */

export interface GoldenStructureStats {
  matteTriangles: number;
  metalTriangles: number;
  glassTriangles: number;
  signTriangles: number;
  boxes: number;
}

export interface GoldenStructures {
  group: THREE.Group;
  stats: GoldenStructureStats;
  dispose(): void;
}

interface Acc {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

interface SignAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

type Rgb = [number, number, number];

interface InstanceLike {
  id: string;
  prefabId: string;
  position: [number, number, number];
  yawDeg?: number;
}

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _m = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

function newAcc(): Acc {
  return { positions: [], normals: [], colors: [], indices: [] };
}

function newSignAcc(): SignAcc {
  return { positions: [], normals: [], uvs: [], indices: [] };
}

function linearTriangles(acc: Acc): number {
  return acc.indices.length / 3;
}

/** Push one world-space quad (corners already CCW from outside). */
function pushWorldQuad(
  acc: Acc,
  p: Array<[number, number, number]>,
  normal: [number, number, number],
  color: Rgb,
): void {
  const base = acc.positions.length / 3;
  for (const c of p) {
    acc.positions.push(c[0], c[1], c[2]);
    acc.normals.push(normal[0], normal[1], normal[2]);
    acc.colors.push(color[0], color[1], color[2]);
  }
  acc.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Oriented box in local space (origin at local box center, optional Euler
 * rotation) transformed by the instance base matrix. Uses the six unit-cube
 * faces with consistent outward winding.
 */
function addBox(
  acc: Acc,
  base: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  sx: number,
  sy: number,
  sz: number,
  color: Rgb,
  rx = 0,
  ry = 0,
  rz = 0,
  counter?: { boxes: number },
): void {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _pos.set(lx, ly, lz);
  _local.compose(_pos, _q, _one);
  _m.multiplyMatrices(base, _local);

  // Matrix columns are the world axes of the local box.
  const c0 = _v0.setFromMatrixColumn(_m, 0).multiplyScalar(sx / 2);
  const c1 = _v1.setFromMatrixColumn(_m, 1).multiplyScalar(sy / 2);
  const c2 = _v2.setFromMatrixColumn(_m, 2).multiplyScalar(sz / 2);
  const ax: [number, number, number] = [c0.x, c0.y, c0.z];
  const ay: [number, number, number] = [c1.x, c1.y, c1.z];
  const az: [number, number, number] = [c2.x, c2.y, c2.z];
  const o = _v3.setFromMatrixPosition(_m);
  const ox = o.x;
  const oy = o.y;
  const oz = o.z;
  const corner = (sx1: number, sy1: number, sz1: number): [number, number, number] => [
    ox + ax[0] * sx1 + ay[0] * sy1 + az[0] * sz1,
    oy + ax[1] * sx1 + ay[1] * sy1 + az[1] * sz1,
    oz + ax[2] * sx1 + ay[2] * sy1 + az[2] * sz1,
  ];
  const n0 = _v0.setFromMatrixColumn(_m, 0).normalize();
  const n1 = _v1.setFromMatrixColumn(_m, 1).normalize();
  const n2 = _v2.setFromMatrixColumn(_m, 2).normalize();
  const nx: [number, number, number] = [n0.x, n0.y, n0.z];
  const ny: [number, number, number] = [n1.x, n1.y, n1.z];
  const nz: [number, number, number] = [n2.x, n2.y, n2.z];
  const neg = (v: [number, number, number]): [number, number, number] => [-v[0], -v[1], -v[2]];

  // +X: BL(+z) BR(-z) TR(-z) TL(+z)
  pushWorldQuad(acc, [corner(1,-1,1), corner(1,-1,-1), corner(1,1,-1), corner(1,1,1)], nx, color);
  // -X
  pushWorldQuad(acc, [corner(-1,-1,-1), corner(-1,-1,1), corner(-1,1,1), corner(-1,1,-1)], neg(nx), color);
  // +Y: BL(-x,+z) BR(+x,+z) TR(+x,-z) TL(-x,-z)
  pushWorldQuad(acc, [corner(-1,1,1), corner(1,1,1), corner(1,1,-1), corner(-1,1,-1)], ny, color);
  // -Y
  pushWorldQuad(acc, [corner(-1,-1,-1), corner(1,-1,-1), corner(1,-1,1), corner(-1,-1,1)], neg(ny), color);
  // +Z: BL(-x,-y) BR(+x,-y) TR(+x,+y) TL(-x,+y)
  pushWorldQuad(acc, [corner(-1,-1,1), corner(1,-1,1), corner(1,1,1), corner(-1,1,1)], nz, color);
  // -Z
  pushWorldQuad(acc, [corner(1,-1,-1), corner(-1,-1,-1), corner(-1,1,-1), corner(1,1,-1)], neg(nz), color);
  if (counter) counter.boxes += 1;
}

/** Thin beam between two local-space points (braces, rails, pipes, ladder). */
function addBeam(
  acc: Acc,
  base: THREE.Matrix4,
  from: [number, number, number],
  to: [number, number, number],
  width: number,
  height: number,
  color: Rgb,
  counter?: { boxes: number },
): void {
  _v0.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const len = _v0.length();
  if (len < 1e-4) return;
  _v0.multiplyScalar(1 / len); // local direction
  // Local up reference; pick a horizontal perpendicular if beam is vertical.
  _v1.set(0, 1, 0);
  if (Math.abs(_v0.dot(_v1)) > 0.98) _v1.set(1, 0, 0);
  _v2.crossVectors(_v0, _v1).normalize(); // width axis
  _v3.crossVectors(_v2, _v0).normalize(); // height axis
  const center: [number, number, number] = [
    (from[0] + to[0]) / 2,
    (from[1] + to[1]) / 2,
    (from[2] + to[2]) / 2,
  ];
  // Build a local rotation matrix whose columns are (widthAxis, heightAxis, dir).
  const mat = new THREE.Matrix4().makeBasis(_v2, _v3, _v0);
  mat.setPosition(center[0], center[1], center[2]);
  _m.multiplyMatrices(base, mat);
  setBoxFromMatrix(acc, _m, width, len, height, color, counter);
}

/** Push an oriented box given a full world matrix and full sizes (used by addBeam). */
function setBoxFromMatrix(
  acc: Acc,
  m: THREE.Matrix4,
  sx: number,
  sy: number,
  sz: number,
  color: Rgb,
  counter?: { boxes: number },
): void {
  const c0 = _v0.setFromMatrixColumn(m, 0).multiplyScalar(sx / 2);
  const c1 = _v1.setFromMatrixColumn(m, 1).multiplyScalar(sy / 2);
  const c2 = _v2.setFromMatrixColumn(m, 2).multiplyScalar(sz / 2);
  const ax: [number, number, number] = [c0.x, c0.y, c0.z];
  const ay: [number, number, number] = [c1.x, c1.y, c1.z];
  const az: [number, number, number] = [c2.x, c2.y, c2.z];
  const o = _v3.setFromMatrixPosition(m);
  const corner = (x: number, y: number, z: number): [number, number, number] => [
    o.x + ax[0] * x + ay[0] * y + az[0] * z,
    o.y + ax[1] * x + ay[1] * y + az[1] * z,
    o.z + ax[2] * x + ay[2] * y + az[2] * z,
  ];
  const n0 = new THREE.Vector3().setFromMatrixColumn(m, 0).normalize();
  const n1 = new THREE.Vector3().setFromMatrixColumn(m, 1).normalize();
  const n2 = new THREE.Vector3().setFromMatrixColumn(m, 2).normalize();
  const nx: [number, number, number] = [n0.x, n0.y, n0.z];
  const ny: [number, number, number] = [n1.x, n1.y, n1.z];
  const nz: [number, number, number] = [n2.x, n2.y, n2.z];
  const neg = (v: [number, number, number]): [number, number, number] => [-v[0], -v[1], -v[2]];
  pushWorldQuad(acc, [corner(1,-1,1), corner(1,-1,-1), corner(1,1,-1), corner(1,1,1)], nx, color);
  pushWorldQuad(acc, [corner(-1,-1,-1), corner(-1,-1,1), corner(-1,1,1), corner(-1,1,-1)], neg(nx), color);
  pushWorldQuad(acc, [corner(-1,1,1), corner(1,1,1), corner(1,1,-1), corner(-1,1,-1)], ny, color);
  pushWorldQuad(acc, [corner(-1,-1,-1), corner(1,-1,-1), corner(1,-1,1), corner(-1,-1,1)], neg(ny), color);
  pushWorldQuad(acc, [corner(-1,-1,1), corner(1,-1,1), corner(1,1,1), corner(-1,1,1)], nz, color);
  pushWorldQuad(acc, [corner(1,-1,-1), corner(-1,-1,-1), corner(-1,1,-1), corner(1,1,-1)], neg(nz), color);
  if (counter) counter.boxes += 1;
}

/** Gabled roof prism (ridge along local X) on top of a flat building box. */
function addPrismRoof(
  acc: Acc,
  base: THREE.Matrix4,
  halfX: number,
  halfZ: number,
  yEave: number,
  rise: number,
  color: Rgb,
  gableColor: Rgb,
  counter?: { boxes: number },
): void {
  const tp = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(x, y, z).applyMatrix4(base);
    return [_v0.x, _v0.y, _v0.z];
  };
  const tn = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(x, y, z).transformDirection(base);
    const l = _v0.length() || 1;
    return [_v0.x / l, _v0.y / l, _v0.z / l];
  };
  const yRidge = yEave + rise;
  const eaveL = -halfX;
  const eaveR = halfX;
  const eaveB = halfZ;
  const eaveF = -halfZ;
  // +Z slope (faces +y +z)
  const nPlus = tn(0, halfZ, rise);
  pushWorldQuad(
    acc,
    [tp(eaveL, yEave, eaveB), tp(eaveR, yEave, eaveB), tp(eaveR, yRidge, 0), tp(eaveL, yRidge, 0)],
    nPlus,
    color,
  );
  // -Z slope
  const nMinus = tn(0, halfZ, -rise);
  pushWorldQuad(
    acc,
    [tp(eaveR, yEave, eaveF), tp(eaveL, yEave, eaveF), tp(eaveL, yRidge, 0), tp(eaveR, yRidge, 0)],
    nMinus,
    color,
  );
  // Gable ends (triangles) at x = ±halfX
  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    normal: [number, number, number],
    c: Rgb,
  ): void => {
    const b = acc.positions.length / 3;
    for (const p of [p0, p1, p2]) {
      acc.positions.push(p[0], p[1], p[2]);
      acc.normals.push(normal[0], normal[1], normal[2]);
      acc.colors.push(c[0], c[1], c[2]);
    }
    acc.indices.push(b, b + 1, b + 2);
  };
  const nRight = tn(1, 0, 0);
  const nLeft = tn(-1, 0, 0);
  pushTri(
    tp(eaveR, yEave, eaveF),
    tp(eaveR, yEave, eaveB),
    tp(eaveR, yRidge, 0),
    nRight,
    gableColor,
  );
  pushTri(
    tp(eaveL, yEave, eaveB),
    tp(eaveL, yEave, eaveF),
    tp(eaveL, yRidge, 0),
    nLeft,
    gableColor,
  );
  if (counter) counter.boxes += 2;
}

// ---------------------------------------------------------------------------
// Sign atlas (procedural bitmap font, no external assets / canvas dependency)
// ---------------------------------------------------------------------------

const FONT: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['#...#', '#...#', '#...#', '#####', '....#', '....#', '....#'],
  '5': ['#####', '#....', '#....', '####.', '....#', '....#', '####.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '>': ['#....', '##...', '###..', '####.', '###..', '##...', '#....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

const SIGN_CELL_W = 128;
const SIGN_CELL_H = 64;
const SIGN_COLS = 4;
const SIGN_ROWS = 4;
const SIGN_ATLAS_W = SIGN_CELL_W * SIGN_COLS;
const SIGN_ATLAS_H = SIGN_CELL_H * SIGN_ROWS;

interface SignCell {
  text: string;
  bg: number;
  fg: number;
}

// 4 x 4 atlas cells, row-major (index 0 = top-left).
const SIGN_CELLS: SignCell[] = [
  { text: 'BLUE BASE', bg: 0x234a6e, fg: 0xe8f1f7 }, // 0
  { text: 'RED BASE', bg: 0x6f2a25, fg: 0xf6ece4 }, // 1
  { text: 'SECTOR A', bg: 0x17272b, fg: 0x6fe0cf }, // 2
  { text: 'DEPOT 04', bg: 0x3d4438, fg: 0xe3ddc9 }, // 3
  { text: 'DANGER', bg: 0xc9a33a, fg: 0x1b1a16 }, // 4
  { text: 'KEEP CLEAR', bg: 0x1c2426, fg: 0xe8c655 }, // 5
  { text: 'A', bg: 0x17272b, fg: 0x6fe0cf }, // 6
  { text: 'WAREHOUSE', bg: 0x465158, fg: 0xe6ebed }, // 7
  { text: 'B', bg: 0x22364a, fg: 0x8fc3ef }, // 8
  { text: 'C', bg: 0x4a2622, fg: 0xef9d92 }, // 9
  { text: 'SUPPLY', bg: 0x3d4438, fg: 0xd8cf9a }, // 10
  { text: 'CROSSING', bg: 0x17272b, fg: 0xf4c152 }, // 11
  { text: '07', bg: 0x2c3338, fg: 0xe6ebed }, // 12
  { text: '02', bg: 0x2c3338, fg: 0xe6ebed }, // 13
  { text: 'WATCH', bg: 0x3a2f23, fg: 0xe8d7b5 }, // 14
  { text: 'MEDICAL', bg: 0x5b2020, fg: 0xf5ecec }, // 15
];

function buildSignAtlas(): THREE.DataTexture {
  const data = new Uint8Array(SIGN_ATLAS_W * SIGN_ATLAS_H * 4);
  const put = (x: number, y: number, hex: number, alpha = 255): void => {
    if (x < 0 || y < 0 || x >= SIGN_ATLAS_W || y >= SIGN_ATLAS_H) return;
    const i = (y * SIGN_ATLAS_W + x) * 4;
    data[i] = (hex >> 16) & 0xff;
    data[i + 1] = (hex >> 8) & 0xff;
    data[i + 2] = hex & 0xff;
    data[i + 3] = alpha;
  };
  for (let idx = 0; idx < SIGN_CELLS.length; idx += 1) {
    const cell = SIGN_CELLS[idx];
    const col = idx % SIGN_COLS;
    const row = Math.floor(idx / SIGN_COLS);
    const x0 = col * SIGN_CELL_W;
    const y0 = row * SIGN_CELL_H;
    for (let y = 0; y < SIGN_CELL_H; y += 1) {
      for (let x = 0; x < SIGN_CELL_W; x += 1) {
        // Subtle vertical gradient + border frame.
        const border =
          x < 3 || y < 3 || x >= SIGN_CELL_W - 3 || y >= SIGN_CELL_H - 3;
        const inner = x === 6 || y === 6 || x === SIGN_CELL_W - 7 || y === SIGN_CELL_H - 7;
        let hex = cell.bg;
        if (border) hex = cell.fg;
        else if (inner) {
          const bg = cell.bg;
          hex = ((bg & 0xfefefe) >> 1) | 0x202020;
        }
        put(x0 + x, y0 + y, hex);
      }
    }
    const scale = cell.text.length <= 1 ? 5 : cell.text.length <= 6 ? 3 : 2;
    const glyphW = 5 * scale;
    const glyphH = 7 * scale;
    const pad = scale;
    const totalW = cell.text.length * glyphW + (cell.text.length - 1) * pad;
    let cursorX = x0 + Math.max(4, Math.floor((SIGN_CELL_W - totalW) / 2));
    const cursorY = y0 + Math.floor((SIGN_CELL_H - glyphH) / 2);
    for (const ch of cell.text) {
      const glyph = FONT[ch] ?? FONT[' '];
      for (let gy = 0; gy < 7; gy += 1) {
        for (let gx = 0; gx < 5; gx += 1) {
          if (glyph[gy][gx] !== '#') continue;
          for (let sy = 0; sy < scale; sy += 1) {
            for (let sx = 0; sx < scale; sx += 1) {
              put(cursorX + gx * scale + sx, cursorY + gy * scale + sy, cell.fg);
            }
          }
        }
      }
      cursorX += glyphW + pad;
    }
  }
  const tex = new THREE.DataTexture(data, SIGN_ATLAS_W, SIGN_ATLAS_H, THREE.RGBAFormat);
  tex.name = 'golden:sign-atlas';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Add a double-sided sign quad in local space facing local +Z rotated by yawLocal. */
function addSign(
  acc: SignAcc,
  base: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  width: number,
  height: number,
  yawLocal: number,
  cellIndex: number,
): void {
  const col = cellIndex % SIGN_COLS;
  const row = Math.floor(cellIndex / SIGN_COLS);
  // DataTexture row 0 is the top of the atlas; UV v=0 samples row 0 (flipY=false),
  // so map the top of the glyph cell to the top of the quad accordingly.
  const u0 = (col * SIGN_CELL_W) / SIGN_ATLAS_W;
  const u1 = ((col + 1) * SIGN_CELL_W) / SIGN_ATLAS_W;
  const v0 = (row * SIGN_CELL_H) / SIGN_ATLAS_H;
  const v1 = ((row + 1) * SIGN_CELL_H) / SIGN_ATLAS_H;
  _e.set(0, yawLocal, 0, 'YXZ');
  _q.setFromEuler(_e);
  _pos.set(lx, ly, lz);
  _local.compose(_pos, _q, _one);
  const m = new THREE.Matrix4().multiplyMatrices(base, _local);
  const tp = (x: number, y: number): [number, number, number] => {
    _v0.set(x, y, 0).applyMatrix4(m);
    return [_v0.x, _v0.y, _v0.z];
  };
  _v1.set(0, 0, 1).transformDirection(m);
  const l = _v1.length() || 1;
  const normal: [number, number, number] = [_v1.x / l, _v1.y / l, _v1.z / l];
  const hw = width / 2;
  const hh = height / 2;
  // front (+Z local): BL, BR, TR, TL
  const b = acc.positions.length / 3;
  const corners: Array<[number, number, number]> = [
    tp(-hw, -hh),
    tp(hw, -hh),
    tp(hw, hh),
    tp(-hw, hh),
  ];
  const uvRows: Array<[number, number]> = [
    [u0, v1],
    [u1, v1],
    [u1, v0],
    [u0, v0],
  ];
  for (let i = 0; i < 4; i += 1) {
    const p = corners[i];
    acc.positions.push(p[0], p[1], p[2]);
    acc.normals.push(normal[0], normal[1], normal[2]);
    acc.uvs.push(uvRows[i][0], uvRows[i][1]);
  }
  acc.indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
}

// ---------------------------------------------------------------------------
// Per-prefab dressing
// ---------------------------------------------------------------------------

function windowUnit(
  matte: Acc,
  glass: Acc,
  base: THREE.Matrix4,
  cx: number,
  cy: number,
  cz: number,
  w: number,
  h: number,
  face: 'x' | 'z',
  sign: number,
  frame: Rgb,
  sill: Rgb,
  shutter: Rgb,
  counter?: { boxes: number },
  simple = false,
): void {
  const depth = 0.08;
  if (simple) {
    // Cheap variant for secondary faces (glass + single frame + sill).
    if (face === 'z') {
      const zf = cz + sign * 0.02;
      addBox(matte, base, cx, cy, zf, w + 0.24, h + 0.24, depth, frame, 0, 0, 0, counter);
      addBox(glass, base, cx, cy, zf + sign * 0.045, w, h, 0.05, [0.035, 0.06, 0.085], 0, 0, 0, counter);
      addBox(matte, base, cx, cy - h / 2 - 0.16, zf + sign * 0.04, w + 0.42, 0.1, 0.16, sill, 0, 0, 0, counter);
    } else {
      const xf = cx + sign * 0.02;
      addBox(matte, base, xf, cy, cz, depth, h + 0.24, w + 0.24, frame, 0, 0, 0, counter);
      addBox(glass, base, xf + sign * 0.045, cy, cz, 0.05, h, w, [0.035, 0.06, 0.085], 0, 0, 0, counter);
      addBox(matte, base, xf + sign * 0.04, cy - h / 2 - 0.16, cz, 0.16, 0.1, w + 0.42, sill, 0, 0, 0, counter);
    }
    return;
  }
  if (face === 'z') {
    const zf = cz + sign * 0.02;
    addBox(glass, base, cx, cy, zf + sign * 0.03, w, h, 0.05, [0.035, 0.06, 0.085], 0, 0, 0, counter);
    // frame: four strips
    addBox(matte, base, cx, cy + h / 2 + 0.06, zf, w + 0.2, 0.12, depth, frame, 0, 0, 0, counter);
    addBox(matte, base, cx, cy - h / 2 - 0.06, zf, w + 0.2, 0.12, depth, frame, 0, 0, 0, counter);
    addBox(matte, base, cx - w / 2 - 0.06, cy, zf, 0.12, h + 0.12, depth, frame, 0, 0, 0, counter);
    addBox(matte, base, cx + w / 2 + 0.06, cy, zf, 0.12, h + 0.12, depth, frame, 0, 0, 0, counter);
    // sill + cross mullion
    addBox(matte, base, cx, cy - h / 2 - 0.15, zf + sign * 0.04, w + 0.45, 0.1, 0.16, sill, 0, 0, 0, counter);
    addBox(matte, base, cx, cy, zf + sign * 0.04, 0.06, h, 0.06, frame, 0, 0, 0, counter);
    // shutters
    addBox(matte, base, cx - w / 2 - 0.28, cy, zf + sign * 0.02, 0.32, h + 0.06, 0.07, shutter, 0, 0, 0, counter);
    addBox(matte, base, cx + w / 2 + 0.28, cy, zf + sign * 0.02, 0.32, h + 0.06, 0.07, shutter, 0, 0, 0, counter);
  } else {
    const xf = cx + sign * 0.02;
    addBox(glass, base, xf + sign * 0.03, cy, cz, 0.05, h, w, [0.035, 0.06, 0.085], 0, 0, 0, counter);
    addBox(matte, base, xf, cy + h / 2 + 0.06, cz, depth, 0.12, w + 0.2, frame, 0, 0, 0, counter);
    addBox(matte, base, xf, cy - h / 2 - 0.06, cz, depth, 0.12, w + 0.2, frame, 0, 0, 0, counter);
    addBox(matte, base, xf, cy, cz - w / 2 - 0.06, depth, h + 0.12, 0.12, frame, 0, 0, 0, counter);
    addBox(matte, base, xf, cy, cz + w / 2 + 0.06, depth, h + 0.12, 0.12, frame, 0, 0, 0, counter);
    addBox(matte, base, xf + sign * 0.04, cy - h / 2 - 0.15, cz, 0.16, 0.1, w + 0.45, sill, 0, 0, 0, counter);
    addBox(matte, base, xf + sign * 0.04, cy, cz, 0.06, h, 0.06, frame, 0, 0, 0, counter);
    addBox(matte, base, xf + sign * 0.02, cy, cz - w / 2 - 0.28, 0.07, h + 0.06, 0.32, shutter, 0, 0, 0, counter);
    addBox(matte, base, xf + sign * 0.02, cy, cz + w / 2 + 0.28, 0.07, h + 0.06, 0.32, shutter, 0, 0, 0, counter);
  }
}

function dressHouse(
  matte: Acc,
  glass: Acc,
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
  enrich = false,
): void {
  const plinth = rgb(0x8d8678);
  const frame = rgb(0xd9d0be);
  const sill = rgb(0xa89c87);
  const shutter = seed % 2 === 0 ? rgb(0x4e6370) : rgb(0x5d6f55);
  const roof = seed % 3 === 0 ? rgb(0x7d4e3b) : seed % 3 === 1 ? rgb(0x94573d) : rgb(0x6b5a4c);
  const gable = rgb(0xcfc6b3);
  const door = seed % 2 === 0 ? rgb(0x4f3b2c) : rgb(0x3d4a45);
  const awning = seed % 2 === 0 ? rgb(0x516b5b) : rgb(0x7a5a3f);

  // Plinth + corner quoins + belt course.
  addBox(matte, base, 0, 0.24, 5.04, 12.16, 0.48, 0.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, 0, 0.24, -5.04, 12.16, 0.48, 0.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, 6.04, 0.24, 0, 0.12, 0.48, 10.16, plinth, 0, 0, 0, counter);
  addBox(matte, base, -6.04, 0.24, 0, 0.12, 0.48, 10.16, plinth, 0, 0, 0, counter);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(matte, base, sx * 5.92, 2.5, sz * 4.92, 0.22, 5.0, 0.22, frame, 0, 0, 0, counter);
    }
  }
  addBox(matte, base, 0, 3.05, 5.03, 12.06, 0.14, 0.08, frame, 0, 0, 0, counter);
  addBox(matte, base, 0, 3.05, -5.03, 12.06, 0.14, 0.08, frame, 0, 0, 0, counter);
  addBox(matte, base, 6.03, 3.05, 0, 0.08, 0.14, 10.06, frame, 0, 0, 0, counter);
  addBox(matte, base, -6.03, 3.05, 0, 0.08, 0.14, 10.06, frame, 0, 0, 0, counter);

  // Pitched roof above the existing flat roof slab.
  addPrismRoof(matte, base, 6.7, 5.65, 5.42, 1.85, roof, gable, counter);
  addBox(matte, base, 0, 5.48, 0, 12.8, 0.12, 10.8, rgb(0x6a655a), 0, 0, 0, counter);
  // Chimney + roof vent pipe.
  addBox(matte, base, -3.6, 6.55, 2.4, 0.7, 1.7, 0.7, rgb(0x8a7a6b), 0, 0, 0, counter);
  addBox(matte, base, -3.6, 7.46, 2.4, 0.86, 0.14, 0.86, rgb(0x5b554d), 0, 0, 0, counter);
  addBox(metal, base, 3.6, 6.2, -1.9, 0.16, 1.6, 0.16, rgb(0x6a7378), 0, 0, 0, counter);

  // Windows: door side (+z) flanking the opening, back (-z), and gable sides.
  windowUnit(matte, glass, base, -4.1, 2.0, 5.0, 1.15, 1.35, 'z', 1, frame, sill, shutter, counter);
  windowUnit(matte, glass, base, 4.1, 2.0, 5.0, 1.15, 1.35, 'z', 1, frame, sill, shutter, counter);
  windowUnit(matte, glass, base, -3.2, 2.0, -5.0, 1.15, 1.35, 'z', -1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, 0, 2.0, -5.0, 1.15, 1.35, 'z', -1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, 3.2, 2.0, -5.0, 1.15, 1.35, 'z', -1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, 6.0, 2.0, -2.3, 1.05, 1.25, 'x', 1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, 6.0, 2.0, 2.3, 1.05, 1.25, 'x', 1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, -6.0, 2.0, -2.3, 1.05, 1.25, 'x', -1, frame, sill, shutter, counter, true);
  windowUnit(matte, glass, base, -6.0, 2.0, 2.3, 1.05, 1.25, 'x', -1, frame, sill, shutter, counter, true);
  // Round attic vent in the gable ends.
  addBox(matte, base, 6.12, 6.05, 0, 0.1, 0.56, 0.56, frame, 0, 0, 0, counter);
  addBox(matte, base, -6.12, 6.05, 0, 0.1, 0.56, 0.56, frame, 0, 0, 0, counter);

  // Door frame (opening x in [-1.5, 1.5] stays walkable), folded-open leaves.
  addBox(matte, base, -1.62, 1.32, 5.06, 0.2, 2.64, 0.18, frame, 0, 0, 0, counter);
  addBox(matte, base, 1.62, 1.32, 5.06, 0.2, 2.64, 0.18, frame, 0, 0, 0, counter);
  addBox(matte, base, 0, 2.68, 5.06, 3.5, 0.2, 0.2, frame, 0, 0, 0, counter);
  addBox(matte, base, -2.22, 1.25, 5.12, 0.86, 2.42, 0.09, door, 0, 0, 0, counter);
  addBox(matte, base, 2.22, 1.25, 5.12, 0.86, 2.42, 0.09, door, 0, 0, 0, counter);
  addBox(metal, base, -1.86, 1.25, 5.19, 0.08, 0.34, 0.06, rgb(0x9aa0a2), 0, 0, 0, counter);
  addBox(metal, base, 1.86, 1.25, 5.19, 0.08, 0.34, 0.06, rgb(0x9aa0a2), 0, 0, 0, counter);
  // Awning over the door (sloped canvas + braces).
  addBox(matte, base, 0, 3.2, 5.72, 4.4, 0.08, 1.5, awning, 0.24, 0, 0, counter);
  addBox(matte, base, 0, 3.34, 5.02, 4.5, 0.16, 0.14, rgb(0x6b6a60), 0, 0, 0, counter);
  addBeam(matte, base, [-2.0, 3.3, 5.1], [-2.0, 3.12, 6.4], 0.08, 0.08, rgb(0x5c5c54), counter);
  addBeam(matte, base, [2.0, 3.3, 5.1], [2.0, 3.12, 6.4], 0.08, 0.08, rgb(0x5c5c54), counter);
  // Ground drain + wall lamps.
  addBeam(metal, base, [0, 0.35, 6.15], [1.5, 0.35, 6.15], 0.14, 0.14, rgb(0x565e63), counter);
  addBox(matte, base, -2.9, 2.05, 5.1, 0.24, 0.34, 0.18, rgb(0xc7b06a), 0, 0, 0, counter);
  addBox(matte, base, 2.9, 2.05, 5.1, 0.24, 0.34, 0.18, rgb(0xc7b06a), 0, 0, 0, counter);

  // Wall patch / notice board + sign.
  addBox(matte, base, 4.0, 1.35, 5.09, 1.6, 0.9, 0.08, rgb(0x7d5f48), 0, 0, 0, counter);
  addSign(signs, base, 4.0, 1.35, 5.15, 1.25, 0.62, 0, seed % 2 === 0 ? 13 : 12);
  addBox(matte, base, -4.0, 1.4, 5.08, 1.9, 1.05, 0.06, rgb(0x9a8f7a), 0, 0, 0, counter);
  addSign(signs, base, -4.0, 1.4, 5.13, 1.55, 0.78, 0, 2);
  // Exposed brick/repair patch on a side wall.
  addBox(matte, base, -6.08, 1.25, -1.4, 0.08, 1.3, 1.8, rgb(0x9a6a50), 0, 0, 0, counter);

  if (enrich) {
  // --- Facade enrichment: balcony, AC units, drainpipes, gutters, steps ---
  const pipe = rgb(0x6c7376);
  // Front balcony above the door (slab + brackets + rail posts).
  addBox(matte, base, 0, 3.18, 5.62, 4.9, 0.14, 1.2, rgb(0x9a9384), 0, 0, 0, counter);
  addBox(matte, base, 0, 3.34, 6.16, 4.9, 0.1, 0.08, rgb(0x5b5e58), 0, 0, 0, counter);
  for (const bx of [-2.3, 2.3]) {
    addBox(matte, base, bx, 3.34, 5.62, 0.08, 0.06, 1.14, rgb(0x5b5e58), 0, 0, 0, counter);
  }
  for (let px = -2.3; px <= 2.31; px += 1.15) {
    addBox(matte, base, px, 3.68, 6.16, 0.07, 0.9, 0.07, rgb(0x535750), 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 4.1, 6.16, 4.7, 0.08, 0.1, rgb(0x6b5f4e), 0, 0, 0, counter);
  addBeam(matte, base, [-2.25, 3.12, 5.05], [-2.25, 2.75, 5.95], 0.1, 0.1, rgb(0x5c5c54), counter);
  addBeam(matte, base, [2.25, 3.12, 5.05], [2.25, 2.75, 5.95], 0.1, 0.1, rgb(0x5c5c54), counter);
  // AC condenser units + fan grille on side walls and back wall.
  for (const [ax, az, face] of [[6.22, -0.4, 1], [-6.22, 0.6, -1], [2.6, -5.22, 2]] as const) {
    if (face === 1 || face === -1) {
      addBox(metal, base, ax, 1.0, az, 0.42, 0.62, 0.95, rgb(0xb2b6b3), 0, 0, 0, counter);
      addBox(matte, base, ax + face * 0.2, 1.0, az, 0.06, 0.44, 0.66, rgb(0x2d3335), 0, 0, 0, counter);
      addBox(metal, base, ax, 0.63, az, 0.3, 0.12, 0.8, rgb(0x737a7b), 0, 0, 0, counter);
    } else {
      addBox(metal, base, ax, 1.0, az, 0.95, 0.62, 0.42, rgb(0xb2b6b3), 0, 0, 0, counter);
      addBox(matte, base, ax, 1.0, az - 0.2, 0.66, 0.44, 0.06, rgb(0x2d3335), 0, 0, 0, counter);
    }
  }
  // Corner drainpipes + eave gutters + ridge cap.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBeam(metal, base, [sx * 5.95, 0.3, sz * 4.95], [sx * 5.95, 5.4, sz * 4.95], 0.16, 0.16, pipe, counter);
    }
    addBox(metal, base, sx * 5.95, 5.42, 0, 0.18, 0.18, 10.1, scaleRgb(pipe, 0.9), 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 7.3, 0, 13.6, 0.16, 0.34, rgb(0x5b4c40), 0, 0, 0, counter);
  // Door step + boot brush rail.
  addBox(matte, base, 0, 0.1, 5.55, 3.2, 0.2, 0.9, rgb(0x8b8578), 0, 0, 0, counter);
  // Subtle weather/grime streaks under sills.
  for (const [gx, gz] of [[-4.1, 5.09], [4.1, 5.09], [-3.2, -5.09], [0, -5.09], [3.2, -5.09]] as const) {
    addBox(matte, base, gx, 1.08, gz, 1.0, 0.42, 0.03, rgb(0x8f846e), 0, 0, 0, counter);
  }
  // Roof water tank silhouette on the rear slope.
  addBox(metal, base, 3.4, 6.85, 2.3, 1.25, 1.25, 1.25, rgb(0x6f6d64), 0, 0, 0, counter);
  addBox(metal, base, 3.4, 7.52, 2.3, 1.38, 0.12, 1.38, rgb(0x4f5251), 0, 0, 0, counter);
  // Rear lean-to utility shed closing the silhouette.
  addBox(matte, base, -3.8, 1.35, -5.85, 2.8, 2.7, 1.6, rgb(0x8d7d68), 0, 0, 0, counter);
  addBox(matte, base, -3.8, 2.78, -5.85, 3.1, 0.16, 1.9, rgb(0x6a5647), 0.0, 0, 0, counter);
  }
}

function dressWarehouse(
  matte: Acc,
  glass: Acc,
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
  enrich = false,
): void {
  const plinth = rgb(0x878b88);
  const pier = rgb(0x9ca3a2);
  const frame = rgb(0xc7cdcd);
  const roofMetal = seed % 3 === 0 ? rgb(0x5c666b) : seed % 3 === 1 ? rgb(0x69747b) : rgb(0x735f50);
  const shutter = rgb(0x5b666c);
  const hazard = rgb(0xd5a933);

  // Plinth around the walls + roof fascia/coping.
  addBox(matte, base, 0, 0.32, 8.04, 24.14, 0.64, 0.14, plinth, 0, 0, 0, counter);
  addBox(matte, base, 0, 0.32, -8.04, 24.14, 0.64, 0.14, plinth, 0, 0, 0, counter);
  addBox(matte, base, 12.04, 0.32, 0, 0.14, 0.64, 16.14, plinth, 0, 0, 0, counter);
  addBox(matte, base, -12.04, 0.32, 0, 0.14, 0.64, 16.14, plinth, 0, 0, 0, counter);
  addBox(metal, base, 0, 6.58, 8.44, 24.9, 0.24, 0.14, roofMetal, 0, 0, 0, counter);
  addBox(metal, base, 0, 6.58, -8.44, 24.9, 0.24, 0.14, roofMetal, 0, 0, 0, counter);
  addBox(metal, base, 12.44, 6.58, 0, 0.14, 0.24, 16.9, roofMetal, 0, 0, 0, counter);
  addBox(metal, base, -12.44, 6.58, 0, 0.14, 0.24, 16.9, roofMetal, 0, 0, 0, counter);
  // Concrete pilasters along walls.
  for (let x = -10; x <= 10; x += 4) {
    if (Math.abs(x) <= 2) continue;
    addBox(matte, base, x, 3.0, 8.04, 0.46, 6.0, 0.14, pier, 0, 0, 0, counter);
    addBox(matte, base, x, 3.0, -8.04, 0.46, 6.0, 0.14, pier, 0, 0, 0, counter);
  }
  for (let z = -4; z <= 4; z += 4) {
    addBox(matte, base, 12.04, 3.0, z, 0.14, 6.0, 0.46, pier, 0, 0, 0, counter);
    addBox(matte, base, -12.04, 3.0, z, 0.14, 6.0, 0.46, pier, 0, 0, 0, counter);
  }
  // Top wall band.
  addBox(matte, base, 0, 5.72, 8.03, 24.06, 0.26, 0.1, pier, 0, 0, 0, counter);
  addBox(matte, base, 0, 5.72, -8.03, 24.06, 0.26, 0.1, pier, 0, 0, 0, counter);
  addBox(matte, base, 12.03, 5.72, 0, 0.1, 0.26, 16.06, pier, 0, 0, 0, counter);
  addBox(matte, base, -12.03, 5.72, 0, 0.1, 0.26, 16.06, pier, 0, 0, 0, counter);

  // Clerestory windows along both long walls + sides.
  for (let x = -8; x <= 8; x += 4) {
    if (!(Math.abs(x) <= 2)) {
      addBox(matte, base, x, 4.5, 8.04, 1.96, 0.92, 0.08, frame, 0, 0, 0, counter);
      addBox(glass, base, x, 4.5, 8.095, 1.64, 0.66, 0.05, [0.045, 0.075, 0.1], 0, 0, 0, counter);
      addBox(matte, base, x, 4.5, 8.14, 0.08, 0.66, 0.05, frame, 0, 0, 0, counter);
    }
    addBox(matte, base, x, 4.5, -8.04, 1.96, 0.92, 0.08, frame, 0, 0, 0, counter);
    addBox(glass, base, x, 4.5, -8.095, 1.64, 0.66, 0.05, [0.045, 0.075, 0.1], 0, 0, 0, counter);
    addBox(matte, base, x, 4.5, -8.14, 0.08, 0.66, 0.05, frame, 0, 0, 0, counter);
  }
  for (const z of [-4, 0, 4]) {
    addBox(matte, base, 12.04, 4.5, z, 0.08, 0.92, 1.96, frame, 0, 0, 0, counter);
    addBox(glass, base, 12.095, 4.5, z, 0.05, 0.66, 1.64, [0.045, 0.075, 0.1], 0, 0, 0, counter);
    addBox(matte, base, 12.14, 4.5, z, 0.05, 0.66, 0.08, frame, 0, 0, 0, counter);
    addBox(matte, base, -12.04, 4.5, z, 0.08, 0.92, 1.96, frame, 0, 0, 0, counter);
    addBox(glass, base, -12.095, 4.5, z, 0.05, 0.66, 1.64, [0.045, 0.075, 0.1], 0, 0, 0, counter);
    addBox(matte, base, -12.14, 4.5, z, 0.05, 0.66, 0.08, frame, 0, 0, 0, counter);
  }

  // Loading door on +z (prefab opening x in [-2, 2]): frame, raised shutter, hazard posts, canopy.
  addBox(matte, base, -2.2, 2.75, 8.07, 0.32, 5.5, 0.24, pier, 0, 0, 0, counter);
  addBox(matte, base, 2.2, 2.75, 8.07, 0.32, 5.5, 0.24, pier, 0, 0, 0, counter);
  addBox(metal, base, 0, 5.55, 8.07, 4.72, 0.38, 0.26, frame, 0, 0, 0, counter);
  // Raised roll-up shutter (clear height ~4.2m so the opening remains walkable).
  addBox(metal, base, 0, 4.45, 8.05, 4.0, 1.1, 0.14, shutter, 0, 0, 0, counter);
  for (let i = -3; i <= 3; i += 1) {
    addBox(metal, base, i * 0.55, 4.45, 8.13, 0.09, 1.08, 0.05, rgb(0x3b4449), 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 3.78, 8.1, 4.1, 0.12, 0.18, hazard, 0, 0, 0, counter);
  addBox(matte, base, -1.0, 3.78, 8.16, 1.4, 0.1, 0.06, rgb(0x1e2224), 0.6, 0, 0, counter);
  addBox(matte, base, 1.0, 3.78, 8.16, 1.4, 0.1, 0.06, rgb(0x1e2224), -0.6, 0, 0, counter);
  // Canopy over the loading door + braces.
  addBox(metal, base, 0, 5.0, 9.35, 5.4, 0.1, 2.5, roofMetal, 0.18, 0, 0, counter);
  addBox(metal, base, 0, 5.16, 8.1, 5.6, 0.28, 0.18, rgb(0x4e585d), 0, 0, 0, counter);
  addBeam(metal, base, [-2.5, 5.0, 8.1], [-2.5, 4.86, 10.45], 0.1, 0.1, rgb(0x525c61), counter);
  addBeam(metal, base, [2.5, 5.0, 8.1], [2.5, 4.86, 10.45], 0.1, 0.1, rgb(0x525c61), counter);
  // Door signs + hazard bollards.
  addSign(signs, base, 0, 5.42, 8.22, 3.0, 0.72, 0, 7);
  addSign(signs, base, -8.6, 2.1, 8.16, 2.2, 1.0, 0, 3);
  addSign(signs, base, 8.6, 2.1, 8.16, 1.9, 0.95, 0, 5);
  addBox(matte, base, -2.75, 0.55, 8.7, 0.26, 1.1, 0.26, hazard, 0, 0, 0, counter);
  addBox(matte, base, 2.75, 0.55, 8.7, 0.26, 1.1, 0.26, hazard, 0, 0, 0, counter);
  addBox(matte, base, -2.75, 0.26, 8.7, 0.28, 0.22, 0.28, rgb(0x2b2e30), 0, 0, 0, counter);
  addBox(matte, base, 2.75, 0.26, 8.7, 0.28, 0.22, 0.28, rgb(0x2b2e30), 0, 0, 0, counter);

  // Drainpipes on corners + electrical conduit.
  addBeam(metal, base, [11.92, 0.3, 7.92], [11.92, 6.1, 7.92], 0.18, 0.18, rgb(0x69747a), counter);
  addBeam(metal, base, [-11.92, 0.3, 7.92], [-11.92, 6.1, 7.92], 0.18, 0.18, rgb(0x69747a), counter);
  addBeam(metal, base, [-11.92, 0.3, -7.92], [-11.92, 6.1, -7.92], 0.18, 0.18, rgb(0x69747a), counter);
  addBeam(metal, base, [11.92, 0.3, -7.92], [11.92, 6.1, -7.92], 0.18, 0.18, rgb(0x69747a), counter);
  addBeam(metal, base, [-6, 3.3, 8.12], [6, 3.3, 8.12], 0.1, 0.1, rgb(0x5b6468), counter);

  // Rooftop plant: skylights, vents, AC units, antenna.
  for (const x of [-7, 0, 7]) {
    addBox(glass, base, x, 6.66, -2.4, 2.8, 0.16, 1.5, [0.06, 0.1, 0.13], 0, 0, 0, counter);
    addBox(metal, base, x, 6.58, -2.4, 3.1, 0.1, 1.8, rgb(0x4c555a), 0, 0, 0, counter);
  }
  for (const [x, z] of [[-8, 3.4], [5.5, 3.8], [9.5, 2.6]] as const) {
    addBox(metal, base, x, 6.85, z, 1.5, 0.75, 1.1, rgb(0x707b80), 0, 0, 0, counter);
    addBox(metal, base, x, 7.27, z, 1.2, 0.1, 0.9, rgb(0x434b4f), 0, 0, 0, counter);
  }
  addBeam(metal, base, [-10.5, 6.6, 4.5], [-10.5, 9.2, 4.5], 0.1, 0.1, rgb(0x4d5559), counter);
  addBeam(metal, base, [-10.5, 8.3, 4.5], [-9.6, 8.3, 4.5], 0.06, 0.06, rgb(0x4d5559), counter);
  addBox(metal, base, -8, 6.75, 5.0, 0.55, 0.35, 0.55, rgb(0x5a6266), 0, 0, 0, counter);
  // Back wall sign.
  addSign(signs, base, 0, 4.7, -8.12, 4.2, 1.1, Math.PI, 7);

  if (enrich) {
  // --- Facade enrichment: side loading door, exterior stair, pipework, roof plant ---
  // Closed side roll-up door on +x wall (with frame, ribs, hazard band, sign).
  addBox(matte, base, 12.08, 2.6, 0, 0.24, 5.2, 5.4, rgb(0x9aa2a1), 0, 0, 0, counter);
  addBox(metal, base, 12.22, 2.45, 0, 0.14, 4.4, 4.4, rgb(0x5a656b), 0, 0, 0, counter);
  for (let i = -5; i <= 5; i += 1) {
    addBox(metal, base, 12.31, 2.45, i * 0.38, 0.05, 4.3, 0.1, rgb(0x3c4549), 0, 0, 0, counter);
  }
  addBox(matte, base, 12.34, 4.85, 0, 0.08, 0.2, 4.5, hazard, 0, 0, 0, counter);
  addSign(signs, base, 12.36, 5.25, 0, 3.2, 0.8, Math.PI / 2, 10);
  // Exterior steel staircase + landing on -x side.
  {
    const steel = rgb(0x6d7476);
    addBox(metal, base, -12.65, 2.35, 3.2, 1.5, 0.14, 3.0, steel, 0, 0, 0, counter);
    for (let s = 0; s < 7; s += 1) {
      addBox(metal, base, -12.9, 0.35 + s * 0.3, 0.1 + s * 0.44, 1.1, 0.1, 0.42, rgb(0x7d8486), 0, 0, 0, counter);
    }
    for (const pz of [1.75, 4.65]) {
      addBeam(metal, base, [-13.35, 2.35, pz], [-13.35, 3.4, pz], 0.1, 0.1, steel, counter);
      addBeam(matte, base, [-13.35, 3.4, pz], [-12.05, 3.4, pz], 0.08, 0.08, steel, counter);
    }
    addBeam(matte, base, [-13.35, 3.4, 1.75], [-13.35, 3.4, 4.65], 0.08, 0.08, steel, counter);
    addBox(metal, base, -13.2, 2.1, 1.2, 0.3, 0.3, 2.0, rgb(0x565e60), 0, 0, 0, counter);
  }
  // External pipe bundles, electrical cabinets and wall vents.
  const pipeCol = rgb(0x6b7275);
  addBeam(metal, base, [-11.9, 0.35, 8.05], [-11.9, 5.75, 8.05], 0.2, 0.2, pipeCol, counter);
  addBeam(metal, base, [-11.9, 4.1, 8.08], [-3.6, 4.1, 8.08], 0.14, 0.14, pipeCol, counter);
  addBeam(metal, base, [3.6, 4.1, 8.08], [11.2, 4.1, 8.08], 0.14, 0.14, pipeCol, counter);
  addBox(metal, base, 4.2, 2.0, 8.16, 1.5, 2.1, 0.34, rgb(0x8f9796), 0, 0, 0, counter);
  addBox(matte, base, 4.2, 2.0, 8.35, 1.05, 1.55, 0.04, rgb(0x4d5557), 0, 0, 0, counter);
  addBox(metal, base, -6.2, 4.35, 8.15, 1.3, 0.8, 0.3, rgb(0x8a9292), 0, 0, 0, counter);
  for (let i = -2; i <= 2; i += 1) {
    addBox(matte, base, -6.2 + i * 0.22, 4.35, 8.31, 0.08, 0.6, 0.04, rgb(0x3e4547), 0, 0, 0, counter);
  }
  // Grime band along the base + corner pilasters grime.
  addBox(matte, base, 0, 0.72, 8.1, 23.6, 0.5, 0.05, rgb(0x8a8f89), 0, 0, 0, counter);
  addBox(matte, base, 0, 0.72, -8.1, 23.6, 0.5, 0.05, rgb(0x8a8f89), 0, 0, 0, counter);
  // Rooftop exhaust turbines, duct run, water tank and catwalk rail.
  for (const [tx, tz] of [[-4, 4.6], [4, 4.6], [9, 4.6]] as const) {
    addBox(metal, base, tx, 6.95, tz, 0.9, 0.75, 0.9, rgb(0x687276), 0, 0, 0, counter);
    addBox(metal, base, tx, 7.45, tz, 0.5, 0.3, 0.5, rgb(0x495256), 0, 0.3, 0, counter);
  }
  addBox(metal, base, 0, 6.95, 5.2, 14.0, 0.42, 0.6, rgb(0x5d676b), 0, 0, 0, counter);
  addBox(metal, base, 2.2, 8.05, -5.6, 2.4, 2.4, 2.4, rgb(0x6b6d67), 0, 0, 0, counter);
  addBox(metal, base, 2.2, 9.28, -5.6, 2.55, 0.16, 2.55, rgb(0x4a4e4c), 0, 0, 0, counter);
  for (const rx of [-11, -5.5, 0, 5.5, 11]) {
    addBeam(matte, base, [rx, 6.7, 6.8], [rx, 7.55, 6.8], 0.08, 0.08, rgb(0x50575a), counter);
  }
  addBeam(matte, base, [-11, 7.55, 6.8], [11, 7.55, 6.8], 0.08, 0.08, rgb(0x50575a), counter);
  }
}

function dressBunker(
  matte: Acc,
  glass: Acc,
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const plinth = rgb(0x7e836f);
  const trim = rgb(0x9da58c);
  const steel = rgb(0x4e5a5e);
  const sand = rgb(0xb6a57e);
  // Base plinth, roof coping band.
  addBox(matte, base, 0, 0.28, 4.04, 10.12, 0.56, 0.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, 0, 0.28, -4.04, 10.12, 0.56, 0.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, 5.04, 0.28, 0, 0.12, 0.56, 8.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, -5.04, 0.28, 0, 0.12, 0.56, 8.12, plinth, 0, 0, 0, counter);
  addBox(matte, base, 0, 3.45, 4.04, 10.2, 0.3, 0.14, trim, 0, 0, 0, counter);
  addBox(matte, base, 0, 3.45, -4.04, 10.2, 0.3, 0.14, trim, 0, 0, 0, counter);
  addBox(matte, base, 5.04, 3.45, 0, 0.14, 0.3, 8.2, trim, 0, 0, 0, counter);
  addBox(matte, base, -5.04, 3.45, 0, 0.14, 0.3, 8.2, trim, 0, 0, 0, counter);
  // Overhanging concrete roof lip.
  addBox(matte, base, 0, 3.62, 0, 10.5, 0.2, 8.5, rgb(0x8e9582), 0, 0, 0, counter);

  // Firing slits + frames on the long walls.
  for (const sx of [-3.1, 0, 3.1]) {
    addBox(glass, base, sx, 2.35, 4.03, 1.35, 0.2, 0.06, [0.015, 0.02, 0.025], 0, 0, 0, counter);
    addBox(matte, base, sx, 2.52, 4.06, 1.55, 0.14, 0.1, trim, 0, 0, 0, counter);
    addBox(matte, base, sx, 2.18, 4.06, 1.55, 0.14, 0.1, trim, 0, 0, 0, counter);
    addBox(glass, base, sx, 2.35, -4.03, 1.35, 0.2, 0.06, [0.015, 0.02, 0.025], 0, 0, 0, counter);
    addBox(matte, base, sx, 2.52, -4.06, 1.55, 0.14, 0.1, trim, 0, 0, 0, counter);
    addBox(matte, base, sx, 2.18, -4.06, 1.55, 0.14, 0.1, trim, 0, 0, 0, counter);
  }
  for (const sz of [-2, 0, 2]) {
    addBox(glass, base, 5.03, 2.35, sz, 0.06, 0.2, 1.15, [0.015, 0.02, 0.025], 0, 0, 0, counter);
    addBox(matte, base, 5.06, 2.52, sz, 0.1, 0.14, 1.35, trim, 0, 0, 0, counter);
    addBox(glass, base, -5.03, 2.35, sz, 0.06, 0.2, 1.15, [0.015, 0.02, 0.025], 0, 0, 0, counter);
    addBox(matte, base, -5.06, 2.52, sz, 0.1, 0.14, 1.35, trim, 0, 0, 0, counter);
  }
  // Steel blast door on the -z long face (offset from centre) + step + lamp.
  addBox(metal, base, 3.4, 1.2, -4.06, 1.25, 2.35, 0.14, steel, 0, 0, 0, counter);
  addBox(matte, base, 3.4, 2.42, -4.08, 1.5, 0.14, 0.18, trim, 0, 0, 0, counter);
  addBox(matte, base, 2.74, 1.2, -4.08, 0.14, 2.4, 0.18, trim, 0, 0, 0, counter);
  addBox(matte, base, 4.06, 1.2, -4.08, 0.14, 2.4, 0.18, trim, 0, 0, 0, counter);
  addBox(metal, base, 3.85, 1.2, -4.15, 0.1, 0.32, 0.07, rgb(0x9ba2a4), 0, 0, 0, counter);
  addBox(matte, base, 3.4, 0.14, -4.55, 1.6, 0.24, 0.9, plinth, 0, 0, 0, counter);
  addBox(matte, base, 2.3, 2.7, -4.1, 0.24, 0.22, 0.16, rgb(0xd0b768), 0, 0, 0, counter);
  // Stencil sign + camo stripe.
  addSign(signs, base, -3.1, 1.45, -4.07, 1.55, 0.8, Math.PI, seed % 3 === 0 ? 4 : 6);
  addBox(matte, base, 0, 1.05, -4.05, 10.02, 0.28, 0.05, rgb(0x6e7a67), 0, 0, 0, counter);
  addBox(matte, base, 0, 0.78, -4.05, 10.02, 0.14, 0.05, rgb(0x8d927c), 0, 0, 0, counter);

  // Roof clutter: sandbag clusters, vent, hatch, antenna.
  for (const [x, z] of [[-3.6, 2.5], [-2.4, 2.9], [3.2, 2.6]] as const) {
    addBox(matte, base, x, 3.86, z, 1.1, 0.3, 0.5, sand, 0, 0.25, 0, counter);
    addBox(matte, base, x + 0.15, 4.12, z, 1.05, 0.28, 0.48, sand, 0, -0.2, 0, counter);
  }
  addBox(metal, base, 0.4, 3.95, -2.2, 0.9, 0.42, 0.9, rgb(0x5f686b), 0, 0, 0, counter);
  addBeam(metal, base, [-3.8, 3.7, -2.8], [-3.8, 6.0, -2.8], 0.1, 0.1, rgb(0x454d50), counter);
  addBeam(metal, base, [-3.8, 5.4, -2.8], [-3.2, 5.4, -2.8], 0.06, 0.06, rgb(0x454d50), counter);
}

function dressContainer(
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  prefabTint: Rgb,
  counter: { boxes: number },
): void {
  // Tint-derived darker rails and a lighter roof; keep the base container color.
  const dark: Rgb = [prefabTint[0] * 0.55, prefabTint[1] * 0.55, prefabTint[2] * 0.55];
  const light: Rgb = [prefabTint[0] * 1.12, prefabTint[1] * 1.12, prefabTint[2] * 1.12];
  const rib: Rgb = [prefabTint[0] * 0.86, prefabTint[1] * 0.86, prefabTint[2] * 0.86];
  // Corner posts + top/bottom rails + roof band.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(metal, base, sx * 2.92, 1.3, sz * 1.18, 0.16, 2.6, 0.16, dark, 0, 0, 0, counter);
    }
  }
  addBox(metal, base, 0, 2.56, 1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
  addBox(metal, base, 0, 2.56, -1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
  addBox(metal, base, 0, 0.1, 1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
  addBox(metal, base, 0, 0.1, -1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
  addBox(metal, base, 0, 2.62, 0, 5.96, 0.06, 2.36, light, 0, 0, 0, counter);
  // Corrugated side ribs (every 0.45m on both long sides).
  for (let i = -6; i <= 6; i += 1) {
    const x = i * 0.45;
    addBox(metal, base, x, 1.32, 1.255, 0.13, 2.18, 0.04, rib, 0, 0, 0, counter);
    addBox(metal, base, x, 1.32, -1.255, 0.13, 2.18, 0.04, rib, 0, 0, 0, counter);
  }
  // Door end at +x: frame, twin doors, vertical locking bars, hinges.
  addBox(metal, base, 3.01, 1.32, 0, 0.06, 2.2, 2.0, dark, 0, 0, 0, counter);
  for (const z of [-0.98, 0, 0.98]) {
    addBox(metal, base, 3.05, 1.32, z, 0.05, 2.18, 0.07, rib, 0, 0, 0, counter);
  }
  for (const z of [-0.5, 0.5]) {
    const bar = seed % 2 === 0 ? rgb(0x9aa1a3) : rgb(0x757c7e);
    addBeam(metal, base, [3.09, 0.28, z], [3.09, 2.36, z], 0.06, 0.06, bar, counter);
  }
  // Top/bottom door lock rods.
  addBox(metal, base, 3.08, 2.42, 0, 0.06, 0.12, 2.0, dark, 0, 0, 0, counter);
  addBox(metal, base, 3.08, 0.22, 0, 0.06, 0.12, 2.0, dark, 0, 0, 0, counter);
  // Small stencil panel on the side facing local +z.
  addSign(signs, base, seed % 2 === 0 ? -1.6 : 1.4, 1.55, 1.29, 1.15, 0.58, 0, seed % 3 === 0 ? 10 : seed % 3 === 1 ? 13 : 12);
  // Rust / repair patch.
  addBox(metal, base, seed % 2 === 0 ? 1.9 : -1.7, 0.95, -1.28, 0.95, 0.75, 0.03, rgb(0x6e4a34), 0, 0, 0, counter);
}

function dressWatchtower(
  matte: Acc,
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const wood = rgb(0x8f6a48);
  const darkWood = rgb(0x6b4f36);
  const roof = seed % 2 === 0 ? rgb(0x54635a) : rgb(0x6b5a48);
  const sand = rgb(0xb6a57e);
  // Roof canopy above the platform (overhang), corrugated look.
  addBox(metal, base, 0, 9.05, 0, 5.6, 0.16, 5.6, roof, 0, 0, 0, counter);
  addBox(metal, base, 0, 9.32, 0, 4.8, 0.36, 4.8, roof, 0, 0, 0, counter);
  for (let i = -2; i <= 2; i += 1) {
    addBox(metal, base, i * 1.05, 9.56, 0, 0.16, 0.16, 4.9, rgb(0x454f4b), 0, 0, 0, counter);
  }
  // Corner roof posts from platform to roof.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(matte, base, sx * 2.05, 7.95, sz * 2.05, 0.18, 1.6, 0.18, darkWood, 0, 0, 0, counter);
    }
  }
  // Railings + sandbags on the platform edges.
  for (const side of [-1, 1]) {
    addBox(matte, base, 0, 7.2, side * 2.08, 4.3, 0.14, 0.14, darkWood, 0, 0, 0, counter);
    addBox(matte, base, 0, 6.95, side * 2.08, 4.3, 0.1, 0.1, darkWood, 0, 0, 0, counter);
    addBox(matte, base, side * 2.08, 7.2, 0, 0.14, 0.14, 4.3, darkWood, 0, 0, 0, counter);
    addBox(matte, base, side * 2.08, 6.95, 0, 0.1, 0.1, 4.3, darkWood, 0, 0, 0, counter);
  }
  for (const [x, z, ry] of [[0, 2.0, 0], [0, -2.0, 0], [2.0, 0, 1.57], [-2.0, 0, 1.57]] as const) {
    addBox(matte, base, x, 6.75, z, 1.0, 0.28, 0.42, sand, 0, ry, 0, counter);
  }
  // X braces between legs on the x faces + ladder on the -x face.
  for (const sx of [-1, 1]) {
    addBeam(matte, base, [sx * 1.7, 0.4, -1.7], [sx * 1.7, 5.8, 1.7], 0.12, 0.12, wood, counter);
    addBeam(matte, base, [sx * 1.7, 0.4, 1.7], [sx * 1.7, 5.8, -1.7], 0.12, 0.12, wood, counter);
  }
  addBeam(metal, base, [-2.02, 0.3, 0.35], [-2.02, 6.35, 0.35], 0.08, 0.08, rgb(0x6d7476), counter);
  addBeam(metal, base, [-2.02, 0.3, -0.35], [-2.02, 6.35, -0.35], 0.08, 0.08, rgb(0x6d7476), counter);
  for (let y = 0.7; y < 6.2; y += 0.5) {
    addBeam(metal, base, [-2.02, y, -0.35], [-2.02, y, 0.35], 0.06, 0.06, rgb(0x7a8183), counter);
  }
  // Concrete footings, searchlight, sign.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(matte, base, sx * 1.7, 0.28, sz * 1.7, 0.7, 0.56, 0.7, rgb(0x8f9289), 0, 0, 0, counter);
    }
  }
  addBox(metal, base, 1.4, 7.15, -1.7, 0.42, 0.42, 0.7, rgb(0x575f63), 0, 0, 0, counter);
  addSign(signs, base, 0, 7.55, 2.16, 1.5, 0.6, 0, 14);
}

function dressPillar(
  matte: Acc,
  metal: Acc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const trim = rgb(0xa9a99c);
  const dark = rgb(0x77786f);
  addBox(matte, base, 0, 0.18, 0, 2.12, 0.36, 2.12, dark, 0, 0, 0, counter);
  addBox(matte, base, 0, 2.82, 0, 2.12, 0.28, 2.12, trim, 0, 0, 0, counter);
  addBox(matte, base, 0, 1.5, 1.03, 1.9, 0.24, 0.08, trim, 0, 0, 0, counter);
  addBox(matte, base, 0, 1.5, -1.03, 1.9, 0.24, 0.08, trim, 0, 0, 0, counter);
  // Exposed rebar + chipped top (ruined pillar look).
  for (const [x, z] of [[-0.55, 0.35], [0.4, -0.3], [0.25, 0.5]] as const) {
    addBeam(metal, base, [x, 2.95, z], [x + (seed % 2 ? 0.12 : -0.08), 3.55, z], 0.05, 0.05, rgb(0x5b4b3c), counter);
  }
  addBox(matte, base, seed % 2 === 0 ? -0.55 : 0.55, 3.0, 0.1, 0.7, 0.28, 0.9, rgb(0x8d8f86), 0, 0.3, 0, counter);
  // Hazard band.
  addBox(matte, base, 0, 0.75, 1.07, 1.7, 0.16, 0.05, rgb(0xc9a43d), 0, 0, 0, counter);
}

// ---------------------------------------------------------------------------
// Spawn gate banners (visual masts + textured banner; no collision)
// ---------------------------------------------------------------------------

function addSpawnGates(
  matte: Acc,
  metal: Acc,
  signs: SignAcc,
  pkg: RenderPackage,
  counter: { boxes: number },
): void {
  const center = pkg.controlPoints[0]?.position ?? [0, 0, 0];
  for (const zone of pkg.spawnZones) {
    const cx = (zone.min[0] + zone.max[0]) / 2;
    const cz = (zone.min[2] + zone.max[2]) / 2;
    let dx = center[0] - cx;
    let dz = center[2] - cz;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const gateDist = 11.0;
    const gx = cx + dx * gateDist;
    const gz = cz + dz * gateDist;
    const gy = sampleHeight(pkg.terrain, gx, gz);
    // Local +Z must point along the lane (toward the map center) so the
    // banner spans across the road and faces the spawning player.
    const yaw = Math.atan2(dx, dz);
    const base = new THREE.Matrix4().makeRotationY(yaw).setPosition(gx, gy, gz);
    // In this local frame: local Z points along the lane (toward map center).
    const halfSpan = 3.35;
    const poleH = 4.55;
    for (const side of [-1, 1]) {
      addBox(metal, base, side * halfSpan, poleH / 2, 0, 0.16, poleH, 0.16, rgb(0x3d4448), 0, 0, 0, counter);
      addBox(matte, base, side * halfSpan, 0.18, 0, 0.5, 0.36, 0.5, rgb(0x8a8d84), 0, 0, 0, counter);
      addBox(metal, base, side * halfSpan, poleH + 0.08, 0, 0.22, 0.16, 0.22, rgb(0xc9a43d), 0, 0, 0, counter);
    }
    addBox(metal, base, 0, 4.45, 0, halfSpan * 2 + 0.2, 0.14, 0.14, rgb(0x3d4448), 0, 0, 0, counter);
    // Banner body (cloth backing) + textured sign faces both directions.
    const cell = zone.team === 'blue' ? 0 : 1;
    const bannerW = halfSpan * 2 - 0.35;
    addBox(matte, base, 0, 3.78, 0, bannerW + 0.12, 1.08, 0.06, zone.team === 'blue' ? rgb(0x1d3b57) : rgb(0x57201d), 0, 0, 0, counter);
    addSign(signs, base, 0, 3.78, 0.05, bannerW, 0.96, 0, cell);
    addSign(signs, base, 0, 3.78, -0.05, bannerW, 0.96, Math.PI, cell);
    // Hanging "SECTOR A" plate below the banner.
    addBox(metal, base, 0, 2.95, 0, 2.3, 0.62, 0.07, rgb(0x232e31), 0, 0, 0, counter);
    addSign(signs, base, 0, 2.95, 0.06, 2.16, 0.54, 0, 2);
    addSign(signs, base, 0, 2.95, -0.06, 2.16, 0.54, Math.PI, 2);
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function rgb(hex: number): Rgb {
  return hexToLinearRgb(hex);
}

function scaleRgb(c: Rgb, f: number): Rgb {
  return [Math.min(1.8, c[0] * f), Math.min(1.8, c[1] * f), Math.min(1.8, c[2] * f)];
}

function buildGeometry(acc: Acc): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  geometry.setIndex(acc.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function buildSignGeometry(acc: SignAcc): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  geometry.setIndex(acc.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function collectInstances(pkg: RenderPackage): InstanceLike[] {
  const byId = new Map<string, InstanceLike>();
  for (const chunk of pkg.chunks) {
    for (const inst of chunk.instances) {
      if (!byId.has(inst.id)) byId.set(inst.id, inst as unknown as InstanceLike);
    }
  }
  return Array.from(byId.values());
}

function hashId(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Build merged procedural structure dressing for golden-frontline. */
export function buildGoldenStructures(pkg: RenderPackage): GoldenStructures {
  const matte = newAcc();
  const metal = newAcc();
  const glass = newAcc();
  const signs = newSignAcc();
  const counter = { boxes: 0 };
  const instances = collectInstances(pkg);
  const prefabTints = new Map<string, Rgb>();
  // Recompute container colors the same way as golden-tint.ts so rails/ribs match.
  for (const prefab of ['container-6x2.6x2.5']) {
    for (const inst of instances) {
      if (inst.prefabId === prefab) {
        prefabTints.set(inst.id, goldenPartTint(inst.prefabId, inst.id, 'metal'));
      }
    }
  }

  for (const inst of instances) {
    const [x, y, z] = inst.position;
    const yaw = ((inst.yawDeg ?? 0) * Math.PI) / 180;
    const base = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
    const seed = hashId(`${inst.prefabId}:${inst.id}`);
    switch (inst.prefabId) {
      case 'house-12x5x10':
        dressHouse(matte, glass, metal, signs, base, seed, counter, Math.abs(x) <= 78 && Math.abs(z) <= 78);
        break;
      case 'warehouse-24x8x16':
        dressWarehouse(matte, glass, metal, signs, base, seed, counter, Math.abs(x) <= 128 && Math.abs(z) <= 78);
        break;
      case 'bunker-10x3.5x8':
        dressBunker(matte, glass, metal, signs, base, seed, counter);
        break;
      case 'container-6x2.6x2.5':
        dressContainer(metal, signs, base, seed, prefabTints.get(inst.id) ?? [0.5, 0.5, 0.5], counter);
        break;
      case 'watchtower-4x9x4':
        dressWatchtower(matte, metal, signs, base, seed, counter);
        break;
      case 'pillar-2x3x2':
        dressPillar(matte, metal, base, seed, counter);
        break;
      default:
        break;
    }
  }
  addSpawnGates(matte, metal, signs, pkg, counter);

  const group = new THREE.Group();
  group.name = `golden-structures:${pkg.mapId}`;
  const disposables: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture> = [];
  const matteGeo = buildGeometry(matte);
  if (matteGeo) {
    const mat = new THREE.MeshStandardMaterial({
      name: 'golden:detail-matte',
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.03,
    });
    const mesh = new THREE.Mesh(matteGeo, mat);
    mesh.name = 'golden:structures:matte';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(matteGeo, mat);
  }
  const metalGeo = buildGeometry(metal);
  if (metalGeo) {
    const mat = new THREE.MeshStandardMaterial({
      name: 'golden:detail-metal',
      vertexColors: true,
      roughness: 0.46,
      metalness: 0.55,
    });
    const mesh = new THREE.Mesh(metalGeo, mat);
    mesh.name = 'golden:structures:metal';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(metalGeo, mat);
  }
  const glassGeo = buildGeometry(glass);
  if (glassGeo) {
    const mat = new THREE.MeshStandardMaterial({
      name: 'golden:detail-glass',
      vertexColors: true,
      roughness: 0.16,
      metalness: 0.35,
    });
    const mesh = new THREE.Mesh(glassGeo, mat);
    mesh.name = 'golden:structures:glass';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(glassGeo, mat);
  }
  const signGeo = buildSignGeometry(signs);
  if (signGeo) {
    const atlas = buildSignAtlas();
    const mat = new THREE.MeshStandardMaterial({
      name: 'golden:detail-signs',
      map: atlas,
      roughness: 0.78,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(signGeo, mat);
    mesh.name = 'golden:structures:signs';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(signGeo, mat, atlas);
  }
  const stats: GoldenStructureStats = {
    matteTriangles: linearTriangles(matte),
    metalTriangles: linearTriangles(metal),
    glassTriangles: linearTriangles(glass),
    signTriangles: signs.indices.length / 3,
    boxes: counter.boxes,
  };
  return {
    group,
    stats,
    dispose(): void {
      for (const item of disposables) item.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
