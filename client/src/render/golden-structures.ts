import * as THREE from 'three';
import { goldenPartTint, hexToLinearRgb } from './golden-tint';
import { sampleHeight, type RenderPackage } from './world-package';
import {
  FACADE,
  facadeCell,
  makeGoldenFacadeAtlas,
  makeGoldenWallTexture,
} from './golden-textures';

/**
 * Procedural V3 town dressing for golden-frontline structures.
 *
 * Facades are painted with a self-made alpha-cut facade atlas on textured
 * quads (cheap: 2 tris per window instead of boxed frames), while 3D boxes
 * are reserved for silhouette / depth details: plinths, cornices, awnings,
 * balconies, AC units, pipes, roof equipment, signage and gate banners.
 * Buildings are dressed as 2-4 storey town blocks (extra upper storeys are
 * purely visual above the 5m collidable prefab house) and industrial halls.
 * Merged into matte / metal / wall / facade / lit / signs meshes: 6 draw
 * calls, vertex-colored, every tier including low.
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

type Rgb = [number, number, number];

interface Acc {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

interface UvAcc extends Acc {
  uvs: number[];
}

interface SignAcc extends UvAcc {}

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
const _m2 = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

function newAcc(): Acc {
  return { positions: [], normals: [], colors: [], indices: [] };
}

function newUvAcc(): UvAcc {
  return { positions: [], normals: [], colors: [], uvs: [], indices: [] };
}

function newSignAcc(): SignAcc {
  return newUvAcc();
}

function rgb(hex: number): Rgb {
  return hexToLinearRgb(hex);
}

function mulRgb(c: Rgb, f: number): Rgb {
  return [c[0] * f, c[1] * f, c[2] * f];
}

function pushQuad(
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

function pushQuadUv(
  acc: UvAcc,
  p: Array<[number, number, number]>,
  normal: [number, number, number],
  color: Rgb,
  uv: Array<[number, number]>,
): void {
  const base = acc.positions.length / 3;
  for (let i = 0; i < 4; i += 1) {
    const c = p[i];
    acc.positions.push(c[0], c[1], c[2]);
    acc.normals.push(normal[0], normal[1], normal[2]);
    acc.colors.push(color[0], color[1], color[2]);
    acc.uvs.push(uv[i][0], uv[i][1]);
  }
  acc.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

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
  pushQuad(acc, [corner(1, -1, 1), corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1)], nx, color);
  pushQuad(acc, [corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1)], neg(nx), color);
  pushQuad(acc, [corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1), corner(-1, 1, -1)], ny, color);
  pushQuad(acc, [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)], neg(ny), color);
  pushQuad(acc, [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)], nz, color);
  pushQuad(acc, [corner(1, -1, -1), corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1)], neg(nz), color);
  if (counter) counter.boxes += 1;
}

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
  setBoxFromMatrix(acc, _m, sx, sy, sz, color, counter);
}

/** Textured box for extra storeys / annexes (world-local tiled wall UVs). */
function addBoxUv(
  acc: UvAcc,
  base: THREE.Matrix4,
  lx: number,
  ly: number,
  lz: number,
  sx: number,
  sy: number,
  sz: number,
  color: Rgb,
  tile = 3.4,
  counter?: { boxes: number },
): void {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const tp = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(lx + x, ly + y, lz + z).applyMatrix4(base);
    return [_v0.x, _v0.y, _v0.z];
  };
  const tn = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(x, y, z).transformDirection(base).normalize();
    return [_v0.x, _v0.y, _v0.z];
  };
  const face = (
    p: Array<[number, number, number]>,
    n: [number, number, number],
    uv: Array<[number, number]>,
  ): void => pushQuadUv(acc, p, n, color, uv);
  const u = (v: number) => v / tile;
  // +X
  face(
    [tp(hx, -hy, hz), tp(hx, -hy, -hz), tp(hx, hy, -hz), tp(hx, hy, hz)],
    tn(1, 0, 0),
    [[u(0), u(0)], [u(sz), u(0)], [u(sz), u(sy)], [u(0), u(sy)]],
  );
  // -X
  face(
    [tp(-hx, -hy, -hz), tp(-hx, -hy, hz), tp(-hx, hy, hz), tp(-hx, hy, -hz)],
    tn(-1, 0, 0),
    [[u(0), u(0)], [u(sz), u(0)], [u(sz), u(sy)], [u(0), u(sy)]],
  );
  // +Y
  face(
    [tp(-hx, hy, hz), tp(hx, hy, hz), tp(hx, hy, -hz), tp(-hx, hy, -hz)],
    tn(0, 1, 0),
    [[u(0), u(0)], [u(sx), u(0)], [u(sx), u(sz)], [u(0), u(sz)]],
  );
  // -Y
  face(
    [tp(-hx, -hy, -hz), tp(hx, -hy, -hz), tp(hx, -hy, hz), tp(-hx, -hy, hz)],
    tn(0, -1, 0),
    [[u(0), u(0)], [u(sx), u(0)], [u(sx), u(sz)], [u(0), u(sz)]],
  );
  // +Z
  face(
    [tp(-hx, -hy, hz), tp(hx, -hy, hz), tp(hx, hy, hz), tp(-hx, hy, hz)],
    tn(0, 0, 1),
    [[u(0), u(0)], [u(sx), u(0)], [u(sx), u(sy)], [u(0), u(sy)]],
  );
  // -Z
  face(
    [tp(hx, -hy, -hz), tp(-hx, -hy, -hz), tp(-hx, hy, -hz), tp(hx, hy, -hz)],
    tn(0, 0, -1),
    [[u(0), u(0)], [u(sx), u(0)], [u(sx), u(sy)], [u(0), u(sy)]],
  );
  if (counter) counter.boxes += 1;
}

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
  _v0.multiplyScalar(1 / len);
  _v1.set(0, 1, 0);
  if (Math.abs(_v0.dot(_v1)) > 0.98) _v1.set(1, 0, 0);
  _v2.crossVectors(_v0, _v1).normalize();
  _v3.crossVectors(_v2, _v0).normalize();
  const center: [number, number, number] = [
    (from[0] + to[0]) / 2,
    (from[1] + to[1]) / 2,
    (from[2] + to[2]) / 2,
  ];
  const mat = new THREE.Matrix4().makeBasis(_v2, _v3, _v0);
  mat.setPosition(center[0], center[1], center[2]);
  _m2.multiplyMatrices(base, mat);
  setBoxFromMatrix(acc, _m2, width, len, height, color, counter);
}

/** Gabled roof prism (ridge along local X) sitting on a building. */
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
    _v0.set(x, y, z).transformDirection(base).normalize();
    return [_v0.x, _v0.y, _v0.z];
  };
  const yRidge = yEave + rise;
  pushQuad(
    acc,
    [tp(-halfX, yEave, halfZ), tp(halfX, yEave, halfZ), tp(halfX, yRidge, 0), tp(-halfX, yRidge, 0)],
    tn(0, halfZ, rise),
    color,
  );
  pushQuad(
    acc,
    [tp(halfX, yEave, -halfZ), tp(-halfX, yEave, -halfZ), tp(-halfX, yRidge, 0), tp(halfX, yRidge, 0)],
    tn(0, halfZ, -rise),
    color,
  );
  const tri = (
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
  tri(tp(halfX, yEave, -halfZ), tp(halfX, yEave, halfZ), tp(halfX, yRidge, 0), tn(1, 0, 0), gableColor);
  tri(tp(-halfX, yEave, halfZ), tp(-halfX, yEave, -halfZ), tp(-halfX, yRidge, 0), tn(-1, 0, 0), gableColor);
  if (counter) counter.boxes += 2;
}

/** Place a facade-atlas quad on a building face (local coordinates). */
function addFacade(
  acc: UvAcc,
  base: THREE.Matrix4,
  face: 'x' | 'z',
  sign: number,
  cx: number,
  cy: number,
  cz: number,
  w: number,
  h: number,
  cellIndex: number,
  color: Rgb = [1, 1, 1],
): void {
  const { col, row } = facadeCell(cellIndex);
  const cw = 1 / 4;
  const ch = 1 / 4;
  const u0 = col * cw;
  const u1 = (col + 1) * cw;
  const v0 = row * ch;
  const v1 = (row + 1) * ch;
  const tp = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(x, y, z).applyMatrix4(base);
    return [_v0.x, _v0.y, _v0.z];
  };
  const tn = (x: number, y: number, z: number): [number, number, number] => {
    _v0.set(x, y, z).transformDirection(base).normalize();
    return [_v0.x, _v0.y, _v0.z];
  };
  const hw = w / 2;
  const hh = h / 2;
  if (face === 'z') {
    const n = tn(0, 0, sign);
    const z = cz + sign * 0.06;
    const xl = cx - sign * hw;
    const xr = cx + sign * hw;
    pushQuadUv(
      acc,
      [tp(xl, cy - hh, z), tp(xr, cy - hh, z), tp(xr, cy + hh, z), tp(xl, cy + hh, z)],
      n,
      color,
      [[u0, v1], [u1, v1], [u1, v0], [u0, v0]],
    );
  } else {
    const n = tn(sign, 0, 0);
    const x = cx + sign * 0.06;
    const zl = cz + sign * hw;
    const zr = cz - sign * hw;
    pushQuadUv(
      acc,
      [tp(x, cy - hh, zl), tp(x, cy - hh, zr), tp(x, cy + hh, zr), tp(x, cy + hh, zl)],
      n,
      color,
      [[u0, v1], [u1, v1], [u1, v0], [u0, v0]],
    );
  }
}

// ---------------------------------------------------------------------------
// Sign atlas (procedural bitmap font, no external assets)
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
const SIGN_ROWS = 6;
const SIGN_ATLAS_W = SIGN_CELL_W * SIGN_COLS;
const SIGN_ATLAS_H = SIGN_CELL_H * SIGN_ROWS;

interface SignCell {
  text: string;
  bg: number;
  fg: number;
}

const SIGN_CELLS: SignCell[] = [
  { text: 'BLUE BASE', bg: 0x234a6e, fg: 0xe8f1f7 }, // 0
  { text: 'RED BASE', bg: 0x6f2a25, fg: 0xf6ece4 }, // 1
  { text: 'SECTOR A', bg: 0x1b2729, fg: 0xa8c4b8 }, // 2
  { text: 'DEPOT 04', bg: 0x3d4438, fg: 0xe3ddc9 }, // 3
  { text: 'DANGER', bg: 0xb3933a, fg: 0x1b1a16 }, // 4
  { text: 'KEEP CLEAR', bg: 0x1c2426, fg: 0xd9bb55 }, // 5
  { text: 'A', bg: 0x1b2729, fg: 0xb9c9bf }, // 6
  { text: 'WAREHOUSE', bg: 0x465158, fg: 0xe6ebed }, // 7
  { text: 'B', bg: 0x22364a, fg: 0x8fc3ef }, // 8
  { text: 'C', bg: 0x4a2622, fg: 0xef9d92 }, // 9
  { text: 'SUPPLY', bg: 0x3d4438, fg: 0xd8cf9a }, // 10
  { text: 'CROSSING', bg: 0x1b2729, fg: 0xd3b46a }, // 11
  { text: '07', bg: 0x2c3338, fg: 0xe6ebed }, // 12
  { text: '02', bg: 0x2c3338, fg: 0xe6ebed }, // 13
  { text: 'WATCH', bg: 0x3a2f23, fg: 0xe8d7b5 }, // 14
  { text: 'MEDICAL', bg: 0x5b2020, fg: 0xf5ecec }, // 15
  { text: 'GARAGE', bg: 0x3f4648, fg: 0xddd7c4 }, // 16
  { text: 'MARKET', bg: 0x5a3a30, fg: 0xf0e4cc }, // 17
  { text: 'FUEL', bg: 0x4a4d3e, fg: 0xd8c37a }, // 18
  { text: 'HOTEL', bg: 0x3b4756, fg: 0xe4e8e8 }, // 19
  { text: 'SHOP', bg: 0x5b4a3a, fg: 0xf0e6cf }, // 20
  { text: 'CAFE', bg: 0x463b30, fg: 0xe8d6a8 }, // 21
  { text: 'AUTO', bg: 0x37444a, fg: 0xd6dddd }, // 22
  { text: 'STORE', bg: 0x3f4b3f, fg: 0xe6e2c8 }, // 23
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
        const border = x < 3 || y < 3 || x >= SIGN_CELL_W - 3 || y >= SIGN_CELL_H - 3;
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
  _v1.set(0, 0, 1).transformDirection(m).normalize();
  const normal: [number, number, number] = [_v1.x, _v1.y, _v1.z];
  const hw = width / 2;
  const hh = height / 2;
  pushQuadUv(
    acc,
    [tp(-hw, -hh), tp(hw, -hh), tp(hw, hh), tp(-hw, hh)],
    normal,
    [1, 1, 1],
    [[u0, v1], [u1, v1], [u1, v0], [u0, v0]],
  );
}

// ---------------------------------------------------------------------------
// Per-prefab dressing
// ---------------------------------------------------------------------------

const WINDOW_CELLS = [
  FACADE.windowDark,
  FACADE.windowShutter,
  FACADE.windowDark,
  FACADE.windowShutter,
  FACADE.windowBroken,
  FACADE.windowDark,
] as const;

/**
 * 2-4 storey townhouse / shop. The collidable 12x5x10 prefab forms the base
 * two storeys; 1-2 additional storeys are rendered as light visual blocks
 * above it (non-colliding, only above head height).
 */
function dressHouse(
  matte: Acc,
  metal: Acc,
  wall: UvAcc,
  facade: UvAcc,
  lit: UvAcc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
  enrich: boolean,
  tint: Rgb,
): void {
  const frameTone = rgb(0x847e72);
  const roofColors = [rgb(0x4d382f), rgb(0x593a30), rgb(0x3d4042), rgb(0x4c4439), rgb(0x44423e), rgb(0x4a3a2f)];
  const roof = roofColors[seed % roofColors.length];
  const gable = mulRgb(tint, 0.82);
  const awning = seed % 3 === 0 ? rgb(0x4a5a4d) : seed % 3 === 1 ? rgb(0x6e4f3c) : rgb(0x545d63);
  const plinth = rgb(0x5c5850);

  // Building style: a dense 2-4 storey town mix: cottages 2F, townhouses 3F,
  // corner blocks 4F, and shopfront blocks (2F with ground-floor storefront).
  const variant = enrich ? seed % 6 : seed % 9 === 0 ? 1 : 0;
  const shop = enrich && (variant === 4 || variant === 5);
  const extraStories = variant === 0 || variant === 4 || variant === 5 ? 0 : variant <= 2 ? 1 + (seed % 2) : 2;
  const wallTint = mulRgb(tint, 0.98);

  // Plinth around the base + corner trims.
  for (const sz of [-1, 1]) {
    addBox(matte, base, 0, 0.24, sz * 5.03, 12.1, 0.48, 0.1, plinth, 0, 0, 0, counter);
  }

  // ---- Ground + base-upper facade (prefab walls at |x|=6, |z|=5) ----
  const floorsBase = 2;
  for (let f = 0; f < floorsBase; f += 1) {
    const wy = 1.62 + f * 2.5;
    // Front (+z) and back (-z).
    for (const sz of [-1, 1]) {
      const face = sz > 0 ? 1 : -1;
      if (sz > 0 && f === 0) {
        // Doorway (opening x in [-1.5, 1.5] remains walkable; dark interior plane).
        addFacade(facade, base, 'z', 1, 0, 1.28, 5.0, 2.7, 2.55, FACADE.darkOpening);
        addBox(matte, base, -1.62, 1.32, 5.06, 0.2, 2.64, 0.18, frameTone, 0, 0, 0, counter);
        addBox(matte, base, 1.62, 1.32, 5.06, 0.2, 2.64, 0.18, frameTone, 0, 0, 0, counter);
        addBox(matte, base, 0, 0.1, 5.5, 3.2, 0.2, 0.9, rgb(0x777267), 0, 0, 0, counter);
        if (shop) {
          addFacade(facade, base, 'z', 1, -3.9, 1.5, 5.0, 3.3, 2.2, FACADE.shopfront);
          addFacade(facade, base, 'z', 1, 3.9, 1.5, 5.0, 3.3, 2.2, FACADE.shopfront);
          addBox(matte, base, 0, 2.82, 5.75, 10.8, 0.1, 1.5, awning, 0.24, 0, 0, counter);
          addBox(matte, base, 0, 2.92, 5.04, 10.8, 0.14, 0.14, rgb(0x53534c), 0, 0, 0, counter);
          const shopSign = [17, 20, 21, 23][seed % 4];
          addBox(matte, base, 0, 3.45, 5.08, 5.2, 0.78, 0.08, rgb(0x2d3133), 0, 0, 0, counter);
          addSign(signs, base, 0, 3.45, 5.14, 4.9, 0.66, 0, shopSign);
        } else {
          const cellA = WINDOW_CELLS[seed % WINDOW_CELLS.length];
          const cellB = WINDOW_CELLS[(seed >> 3) % WINDOW_CELLS.length];
          addFacade(facade, base, 'z', 1, -3.9, 1.65, 5.0, 1.6, 1.55, cellA);
          addFacade(facade, base, 'z', 1, 3.9, 1.65, 5.0, 1.6, 1.55, cellB);
          if (seed % 7 === 0) addFacade(lit, base, 'z', 1, 3.9, 1.65, 5.0, 1.5, 1.45, FACADE.windowLit);
          // Door awning + wall lamps + notice board.
          addBox(matte, base, 0, 2.86, 5.7, 4.2, 0.08, 1.35, awning, 0.24, 0, 0, counter);
          addBox(matte, base, 0, 2.98, 5.02, 4.3, 0.14, 0.14, rgb(0x53534c), 0, 0, 0, counter);
        }
        addBox(matte, base, -2.95, 2.12, 5.08, 0.2, 0.28, 0.16, rgb(0xb8985c), 0, 0, 0, counter);
        // downpipe, electrical box, small notice/mailbox and bullet marks
        addBeam(metal, base, [4.2, 0.2, 5.02], [4.2, 5.0, 5.02], 0.13, 0.13, rgb(0x4e5558), counter);
        addBox(metal, base, 2.35, 1.35, 5.1, 0.42, 0.78, 0.16, rgb(0x6f7472), 0, 0, 0, counter);
        addBox(matte, base, -2.2, 1.72, 5.28, 0.55, 0.36, 0.26, rgb(0x8a3f2c), 0, 0, 0, counter);
        for (let bh = 0; bh < 4; bh += 1) {
          const bx = ((seed >> (bh * 3)) % 90) / 10 - 4.5;
          const by = 0.5 + ((seed >> (bh * 4 + 2)) % 38) / 10;
          addFacade(facade, base, 'z', 1, bx, by, 5.0, 0.16, 0.16, FACADE.darkOpening);
        }
      } else {
        const cells = [FACADE.windowDark, FACADE.windowShutter, FACADE.windowBroken];
        addFacade(facade, base, 'z', face, -3.8, wy + (f === 1 ? 1.35 : 0), face * 5.0, 1.5, 1.5, cells[(seed + f) % 3]);
        addFacade(facade, base, 'z', face, 0, wy + (f === 1 ? 1.35 : 0), face * 5.0, 1.5, 1.5, cells[(seed + f + 1) % 3]);
        addFacade(facade, base, 'z', face, 3.8, wy + (f === 1 ? 1.35 : 0), face * 5.0, 1.5, 1.5, cells[(seed + f + 2) % 3]);
        if ((seed + f) % 6 === 0) {
          addFacade(lit, base, 'z', face, 0, wy + (f === 1 ? 1.35 : 0), face * 5.0, 1.4, 1.4, FACADE.windowLit);
        }
      }
    }
    // Side walls (+x / -x): full window rows on every floor (no blank walls).
    const ySide = f === 0 ? 1.65 : 4.15;
    for (const sx of [-1, 1]) {
      const face = sx > 0 ? 1 : -1;
      for (const z of [-2.9, 0, 2.9]) {
        const cell = WINDOW_CELLS[(seed + Math.round(z * 3) + (sx > 0 ? 1 : 0) + f) % WINDOW_CELLS.length];
        addFacade(facade, base, 'x', face, 6.0, ySide, z, 1.42, 1.5, cell);
      }
      // Wall patch / brick repair / vent / graffiti on alternating sides.
      if ((seed + (sx > 0 ? 1 : 0)) % 3 === 0 && f === 0) {
        addFacade(facade, base, 'x', face, 6.0, 0.95, -4.0, 1.4, 1.1, FACADE.brick);
      } else if ((seed + (sx > 0 ? 0 : 1)) % 4 === 0 && f === 1) {
        addFacade(facade, base, 'x', face, 6.0, 3.9, 4.1, 1.2, 0.9, FACADE.tag, mulRgb(tint, 0.85));
      }
      if (f === 0 && (seed + (sx > 0 ? 2 : 0)) % 2 === 0) {
        addFacade(facade, base, 'x', face, 6.0, 2.55, 0.0, 0.75, 0.55, FACADE.vent);
        addFacade(facade, base, 'x', face, 6.0, 1.15, 4.05, 0.62, 0.62, FACADE.darkOpening);
      }
      if (f === 1) {
        addFacade(facade, base, 'x', face, 6.0, 4.0, 0.25, 0.5, 0.5, FACADE.vent);
      }
    }
  }

  // Belt course between storeys + roof transition.
  addBox(matte, base, 0, 2.95, 5.04, 11.92, 0.16, 0.1, frameTone, 0, 0, 0, counter);
  addBox(matte, base, 0, 2.95, -5.04, 11.92, 0.16, 0.1, frameTone, 0, 0, 0, counter);

  let topY: number;
  if (extraStories > 0) {
    // Visual upper storeys (non-colliding, above the 5m prefab).
    addBox(matte, base, 0, 5.32, 0, 12.35, 0.24, 10.35, frameTone, 0, 0, 0, counter);
    let yBase = 5.44;
    for (let s = 0; s < extraStories; s += 1) {
      const storyH = 2.7;
      const cy = yBase + storyH / 2;
      addBoxUv(wall, base, 0, cy, 0, 11.7, storyH, 9.7, wallTint, 3.4, counter);
      // Windows on all four faces for each upper storey.
      const wCells = [FACADE.windowDark, FACADE.windowShutter, FACADE.windowBroken];
      for (const sz of [-1, 1]) {
        const face = sz > 0 ? 1 : -1;
        for (const x of [-3.8, 0, 3.8]) {
          addFacade(facade, base, 'z', face, x, cy + 0.05, 4.85, 1.45, 1.55, wCells[(seed + s + Math.round(x) + 3) % 3]);
        }
      }
      for (const sx of [-1, 1]) {
        const face = sx > 0 ? 1 : -1;
        for (const z of [-2.6, 2.6]) {
          addFacade(facade, base, 'x', face, 5.85, cy + 0.05, z, 1.45, 1.55, wCells[(seed + s + Math.round(z) + 4) % 3]);
        }
      }
      if ((seed + s) % 4 === 0) {
        addFacade(lit, base, 'z', 1, 0, cy + 0.05, 40 * 0 + 4.85, 1.35, 1.45, FACADE.windowLit);
      }
      yBase += storyH;
    }
    topY = yBase;
    // Parapet + dark flat roof deck.
    addBox(matte, base, 0, topY + 0.18, 0, 12.05, 0.38, 10.05, mulRgb(roof, 1.05), 0, 0, 0, counter);
    addBox(matte, base, 0, topY + 0.09, 0, 11.2, 0.2, 9.2, mulRgb(roof, 0.66), 0, 0, 0, counter);
    // One rooftop unit for silhouette (kept cheap for the triangle budget).
    addBox(metal, base, -2.6, topY + 0.75, 1.6, 1.3, 1.1, 1.3, rgb(0x6a6f6f), 0, 0, 0, counter);
    if (variant === 3) {
      // Corner shop sign on the 4F block.
      addSign(signs, base, 0, 5.2, 5.07, 4.1, 0.6, 0, [16, 19, 22, 7][seed % 4]);
    }
  } else {
    // Pitched roof cottage / shop.
    addPrismRoof(matte, base, 6.6, 5.6, 5.42, 1.8, roof, gable, counter);
    addBox(matte, base, 0, 5.42, 0, 12.7, 0.12, 10.7, rgb(0x4a4640), 0, 0, 0, counter);
    topY = 5.4;
  }

  if (enrich) {
    // Front upper balcony (2F/3F street rows) + slim rail.
    const balY = 2.98;
    addBox(matte, base, 0, balY, 5.6, 4.8, 0.14, 1.15, rgb(0x7e786c), 0, 0, 0, counter);
    for (const px of [-2.2, 2.2]) {
      addBox(matte, base, px, balY + 0.48, 6.12, 0.08, 0.85, 0.08, rgb(0x444844), 0, 0, 0, counter);
    }
    addBox(matte, base, 0, balY + 0.9, 6.12, 4.7, 0.08, 0.1, rgb(0x53493c), 0, 0, 0, counter);
    // One AC unit, electrical box and downpipe on the side wall.
    addBox(metal, base, 6.2, 1.15, -0.4, 0.42, 0.6, 0.92, rgb(0x8e928e), 0, 0, 0, counter);
    addBox(matte, base, 6.38, 1.15, -0.4, 0.06, 0.42, 0.64, rgb(0x2a3032), 0, 0, 0, counter);
    addBox(matte, base, -6.2, 2.3, -3.6, 0.1, 0.8, 0.6, rgb(0x7a807c), 0, 0, 0, counter);
    addBeam(metal, base, [5.9, 0.25, 4.9], [5.9, 5.25, 4.9], 0.14, 0.14, rgb(0x4e5558), counter);
    // Sign / notice board on the front + painted rear service door / vent (quads).
    addSign(signs, base, -4.15, 1.25, 5.07, 1.45, 0.72, 0, [20, 21, 17, 23][seed % 4]);
    addFacade(facade, base, 'z', -1, -3.6, 1.25, 5.0, 1.15, 2.1, FACADE.shutterDoor);
    addFacade(facade, base, 'z', -1, 3.6, 2.6, 5.0, 0.9, 0.7, FACADE.vent);
    addFacade(facade, base, 'z', -1, 1.8, 1.0, 5.0, 1.5, 1.9, FACADE.tag, mulRgb(tint, 0.8));
  }
}

/** Industrial hall / warehouse. */
function dressWarehouse(
  matte: Acc,
  metal: Acc,
  wall: UvAcc,
  facade: UvAcc,
  _lit: UvAcc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
  enrich: boolean,
  tint: Rgb,
): void {
  const plinth = rgb(0x5d5f5a);
  const pier = rgb(0x6f7069);
  const frame = rgb(0x9c9e99);
  const roofMetal = [rgb(0x5b5b55), rgb(0x66594e), rgb(0x4f5457), rgb(0x6b5b4c)][seed % 4];
  const hazard = rgb(0xa88a3e);
  const trim = mulRgb(tint, 0.86);

  // Plinth + roof fascia/coping (attached, no floating bars).
  for (const sz of [-1, 1]) addBox(matte, base, 0, 0.32, sz * 8.03, 24.1, 0.64, 0.12, plinth, 0, 0, 0, counter);
  for (const sx of [-1, 1]) addBox(matte, base, sx * 12.03, 0.32, 0, 0.12, 0.64, 16.1, plinth, 0, 0, 0, counter);
  for (const sz of [-1, 1]) addBox(matte, base, 0, 6.62, sz * 8.42, 24.8, 0.26, 0.22, roofMetal, 0, 0, 0, counter);
  for (const sx of [-1, 1]) addBox(matte, base, sx * 12.42, 6.62, 0, 0.22, 0.26, 16.8, roofMetal, 0, 0, 0, counter);
  // Concrete pilasters (reduced count) + top band.
  for (const x of [-8, 8]) {
    addBox(matte, base, x, 3.0, 8.02, 0.5, 6.0, 0.12, pier, 0, 0, 0, counter);
    addBox(matte, base, x, 3.0, -8.02, 0.5, 6.0, 0.12, pier, 0, 0, 0, counter);
  }
  for (const z of [-4, 4]) {
    addBox(matte, base, 12.02, 3.0, z, 0.12, 6.0, 0.5, pier, 0, 0, 0, counter);
    addBox(matte, base, -12.02, 3.0, z, 0.12, 6.0, 0.5, pier, 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 5.72, 8.03, 24.05, 0.26, 0.1, trim, 0, 0, 0, counter);
  addBox(matte, base, 0, 5.72, -8.03, 24.05, 0.26, 0.1, trim, 0, 0, 0, counter);

  // Facade quads: clerestory strips + lower windows + wall patches.
  for (const x of [-8, -4, 0, 4, 8]) {
    addFacade(facade, base, 'z', 1, x, 4.65, 8.0, 2.3, 0.95, FACADE.stripWindow);
    addFacade(facade, base, 'z', -1, x, 4.65, -8.0, 2.3, 0.95, FACADE.stripWindow);
  }
  for (const x of [-9, -4.5, 4.5, 9]) {
    const cell = [FACADE.windowDark, FACADE.windowBroken, FACADE.windowShutter][(seed + Math.round(x)) & 1 ? 0 : 1];
    addFacade(facade, base, 'z', 1, x, 2.35, 8.03, 1.6, 1.15, cell);
    addFacade(facade, base, 'z', -1, x, 2.35, -8.03, 1.6, 1.15, cell);
  }
  for (const z of [-4.5, 0, 4.5]) {
    addFacade(facade, base, 'x', 1, 12.03, 4.65, z, 2.2, 0.95, FACADE.stripWindow);
    addFacade(facade, base, 'x', -1, -12.03, 4.65, z, 2.2, 0.95, FACADE.stripWindow);
  }
  // Side roll-up doors / patches.
  addFacade(facade, base, 'x', 1, 12.03, 1.75, 0.5, 3.8, 2.9, FACADE.garage);
  addFacade(facade, base, 'x', 1, 12.03, 3.75, -5.4, 1.6, 1.0, FACADE.brick);
  addFacade(facade, base, 'x', -1, -12.03, 3.5, -4.6, 2.0, 1.4, FACADE.grime, mulRgb(tint, 0.8));
  addFacade(facade, base, 'z', -1, -5.0, 1.6, -8.03, 2.4, 1.3, FACADE.tag, mulRgb(tint, 0.82));
  if (seed % 2 === 0) addFacade(facade, base, 'z', 1, 6.5, 1.55, 8.03, 1.6, 2.0, FACADE.boarded);

  // Loading door on +z (prefab opening x in [-2, 2] stays walkable): dark
  // interior plane, raised shutter, hazard band, posts and canopy.
  addFacade(facade, base, 'z', 1, 0, 2.3, 8.0, 3.7, 4.4, FACADE.darkOpening);
  addBox(matte, base, -2.18, 2.8, 8.08, 0.3, 5.6, 0.22, pier, 0, 0, 0, counter);
  addBox(matte, base, 2.18, 2.8, 8.08, 0.3, 5.6, 0.22, pier, 0, 0, 0, counter);
  addBox(matte, base, 0, 5.75, 8.08, 4.7, 0.34, 0.24, frame, 0, 0, 0, counter);
  addFacade(facade, base, 'z', 1, 0, 4.7, 8.12, 3.7, 0.95, FACADE.shutterDoor);
  addBox(matte, base, 0, 4.0, 8.12, 3.9, 0.12, 0.16, hazard, 0, 0, 0, counter);
  addBox(metal, base, 0, 5.15, 9.25, 5.2, 0.12, 2.3, roofMetal, 0.16, 0, 0, counter);
  for (const sx of [-2.3, 2.3]) {
    addBeam(metal, base, [sx, 5.08, 8.1], [sx, 4.55, 10.3], 0.09, 0.09, rgb(0x4c5458), counter);
    addBox(matte, base, sx * 1.18, 0.55, 8.6, 0.26, 1.1, 0.26, hazard, 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 6.12, 8.2, 4.6, 0.72, 0.1, rgb(0x2f3335), 0, 0, 0, counter);
  addSign(signs, base, 0, 6.12, 8.28, 4.3, 0.6, 0, [7, 3, 10, 18][seed % 4]);
  addSign(signs, base, -8.4, 2.05, 8.12, 2.2, 1.0, 0, [3, 5, 10][seed % 3]);
  addSign(signs, base, 8.4, 2.05, 8.12, 1.9, 0.95, 0, seed % 2 === 0 ? 5 : 16);
  addSign(signs, base, 0, 4.6, -8.15, 4.2, 1.15, Math.PI, 7);

  // Drainpipes + electrical cabinet + lamps.
  for (const sx of [-1, 1]) {
    addBeam(metal, base, [sx * 11.9, 0.3, 7.9], [sx * 11.9, 6.25, 7.9], 0.16, 0.16, rgb(0x596165), counter);
  }
  addBox(metal, base, 6.2, 2.15, 8.18, 1.4, 1.75, 0.3, rgb(0x848b89), 0, 0, 0, counter);
  addBox(matte, base, 6.2, 2.15, 8.36, 0.95, 1.25, 0.04, rgb(0x42494b), 0, 0, 0, counter);
  addBox(matte, base, -6.2, 2.25, 8.18, 0.28, 0.34, 0.2, rgb(0xb8985c), 0, 0, 0, counter);

  // Roof: skylights, monitor strips, vents and water tank.
  for (const x of [-6, 6]) {
    addBox(matte, base, x, 6.66, -3.6, 2.8, 0.18, 1.7, rgb(0x3d4245), 0, 0, 0, counter);
    addFacade(facade, base, 'z', 1, x, 6.8, -3.0, 2.4, 0.5, FACADE.stripWindow);
  }
  for (const [vx, vz] of [[-5.5, 2.8], [4.8, 2.2], [9.0, 3.4]] as const) {
    addBox(metal, base, vx, 6.95, vz, 1.0, 0.75, 1.0, rgb(0x5a6265), 0, 0, 0, counter);
    addBox(metal, base, vx, 7.38, vz, 0.56, 0.26, 0.56, rgb(0x3e4649), 0, 0.3, 0, counter);
  }
  addBox(metal, base, -9.0, 7.5, -5.0, 2.2, 2.2, 2.2, rgb(0x646660), 0, 0, 0, counter);
  addBox(matte, base, -9.0, 8.66, -5.0, 2.35, 0.14, 2.35, rgb(0x454947), 0, 0, 0, counter);

  if (enrich) {
    // Exterior steel staircase + landing bolted to the -x wall (no floating bars).
    const steel = rgb(0x5c6365);
    // landing flush with wall (wall surface x = -12)
    addBox(metal, base, -12.65, 2.42, 3.6, 1.3, 0.14, 2.2, steel, 0, 0, 0, counter);
    // vertical support posts down to the ground
    for (const pz of [2.55, 4.65]) addBeam(metal, base, [-13.25, 0.05, pz], [-13.25, 2.4, pz], 0.12, 0.12, steel, counter);
    // stringers from ground to landing
    addBeam(metal, base, [-12.42, 0.05, -0.2], [-12.42, 2.38, 2.55], 0.14, 0.16, steel, counter);
    addBeam(metal, base, [-12.95, 0.05, -0.2], [-12.95, 2.38, 2.55], 0.14, 0.16, steel, counter);
    for (let s = 0; s < 4; s += 1) {
      const t = s / 4;
      addBox(metal, base, -12.68, 0.26 + t * 1.95, 0.05 + t * 2.3, 0.9, 0.09, 0.55, rgb(0x6a7173), 0, 0, 0, counter);
    }
    for (const pz of [2.55, 4.65]) addBeam(matte, base, [-13.22, 2.42, pz], [-13.22, 3.42, pz], 0.09, 0.09, steel, counter);
    addBeam(matte, base, [-13.22, 3.42, 2.55], [-13.22, 3.42, 4.65], 0.08, 0.08, steel, counter);
    addBeam(matte, base, [-12.1, 3.42, 2.55], [-12.1, 3.42, 4.65], 0.08, 0.08, steel, counter);
    addBeam(matte, base, [-13.22, 3.42, -0.05], [-12.95, 0.95, -0.05], 0.08, 0.08, steel, counter);
    // Wall signage on the long wall + grime band.
    addSign(signs, base, -6.5, 3.35, 8.1, 3.0, 0.72, 0, [7, 16, 22][seed % 3]);
    addFacade(facade, base, 'z', 1, 0, 0.72, 8.0, 23.0, 0.5, FACADE.grime, mulRgb(tint, 0.82));
    addFacade(facade, base, 'z', -1, 0, 0.72, -8.0, 23.0, 0.5, FACADE.grime, mulRgb(tint, 0.82));
  }
  // Small textured roof monitor box for silhouette variety.
  addBoxUv(wall, base, 0, 6.95, 4.6, 10.0, 0.8, 1.2, trim, 3.2, counter);
}

function dressBunker(
  matte: Acc,
  metal: Acc,
  facade: UvAcc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const plinth = rgb(0x666b5c);
  const trim = rgb(0x8e9380);
  const sand = rgb(0xa29374);
  for (const sz of [-1, 1]) addBox(matte, base, 0, 0.28, sz * 4.03, 10.1, 0.56, 0.12, plinth, 0, 0, 0, counter);
  for (const sx of [-1, 1]) addBox(matte, base, sx * 5.03, 0.28, 0, 0.12, 0.56, 8.06, plinth, 0, 0, 0, counter);
  for (const sz of [-1, 1]) addBox(matte, base, 0, 3.42, sz * 4.03, 10.15, 0.3, 0.14, trim, 0, 0, 0, counter);
  for (const sx of [-1, 1]) addBox(matte, base, sx * 5.03, 3.42, 0, 0.14, 0.3, 8.12, trim, 0, 0, 0, counter);
  addBox(matte, base, 0, 3.62, 0, 10.5, 0.2, 8.5, rgb(0x828877), 0, 0, 0, counter);

  // Firing slits painted via facade atlas (dark openings with frame).
  for (const sx of [-3.1, 0, 3.1]) {
    addFacade(facade, base, 'z', 1, sx, 2.35, 4.03, 1.4, 0.34, FACADE.darkOpening);
    addFacade(facade, base, 'z', -1, sx, 2.35, -4.03, 1.4, 0.34, FACADE.darkOpening);
  }
  for (const sz of [-2, 0, 2]) {
    addFacade(facade, base, 'x', 1, 5.03, 2.35, sz, 1.15, 0.34, FACADE.darkOpening);
    addFacade(facade, base, 'x', -1, -5.03, 2.35, sz, 1.15, 0.34, FACADE.darkOpening);
  }
  // Steel blast door + step + lamp.
  addFacade(facade, base, 'z', -1, 3.4, 1.2, -4.05, 1.35, 2.35, FACADE.shutterDoor);
  addBox(matte, base, 3.4, 2.45, -4.08, 1.55, 0.14, 0.18, trim, 0, 0, 0, counter);
  addBox(matte, base, 3.4, 0.14, -4.5, 1.6, 0.24, 0.9, plinth, 0, 0, 0, counter);
  addBox(matte, base, 2.35, 2.75, -4.08, 0.24, 0.22, 0.16, rgb(0xb8985c), 0, 0, 0, counter);
  addSign(signs, base, -3.1, 1.55, -4.07, 1.55, 0.8, Math.PI, seed % 3 === 0 ? 4 : 6);
  // Camo stripe + roof clutter.
  addBox(matte, base, 0, 1.05, -4.05, 10.0, 0.26, 0.05, rgb(0x5f6b58), 0, 0, 0, counter);
  addBox(matte, base, -3.4, 3.86, 2.6, 1.1, 0.3, 0.5, sand, 0, 0.25, 0, counter);
  addBox(metal, base, 0.4, 3.95, -2.2, 0.9, 0.42, 0.9, rgb(0x565e61), 0, 0, 0, counter);
  addBeam(metal, base, [-3.8, 3.7, -2.8], [-3.8, 5.6, -2.8], 0.09, 0.09, rgb(0x40484b), counter);
}

function dressContainer(
  metal: Acc,
  facade: UvAcc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  prefabTint: Rgb,
  counter: { boxes: number },
): void {
  const dark: Rgb = mulRgb(prefabTint, 0.62);
  const light: Rgb = mulRgb(prefabTint, 1.15);
  const rib: Rgb = mulRgb(prefabTint, 0.9);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(metal, base, sx * 2.92, 1.3, sz * 1.18, 0.16, 2.6, 0.16, dark, 0, 0, 0, counter);
    }
  }
  for (const sz of [-1, 1]) {
    addBox(metal, base, 0, 2.56, sz * 1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
    addBox(metal, base, 0, 0.1, sz * 1.22, 6.02, 0.14, 0.08, dark, 0, 0, 0, counter);
  }
  addBox(metal, base, 0, 2.62, 0, 5.96, 0.06, 2.36, light, 0, 0, 0, counter);
  for (let i = -5; i <= 5; i += 5) {
    const x = i * 0.5;
    addBox(metal, base, x, 1.32, 1.255, 0.2, 2.18, 0.05, rib, 0, 0, 0, counter);
    addBox(metal, base, x, 1.32, -1.255, 0.2, 2.18, 0.05, rib, 0, 0, 0, counter);
  }
  addBox(metal, base, 3.01, 1.32, 0, 0.06, 2.2, 2.0, dark, 0, 0, 0, counter);
  addBox(metal, base, 0.6, 1.8, 1.27, 1.1, 0.55, 0.04, dark, 0, 0, 0, counter);
  addSign(signs, base, seed % 2 === 0 ? -1.6 : 1.4, 1.55, 1.29, 1.05, 0.52, 0, seed % 3 === 0 ? 10 : seed % 3 === 1 ? 13 : 12);
  addFacade(facade, base, 'z', -1, seed % 2 === 0 ? 1.8 : -1.8, 0.95, -1.26, 0.95, 0.65, FACADE.tag, mulRgb(prefabTint, 0.7));
}

function dressWatchtower(
  matte: Acc,
  metal: Acc,
  signs: SignAcc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const wood = rgb(0x6b5540);
  const darkWood = rgb(0x52402e);
  const roof = seed % 2 === 0 ? rgb(0x47524b) : rgb(0x54483a);
  const sand = rgb(0xa29374);
  addBox(metal, base, 0, 9.05, 0, 5.6, 0.16, 5.6, roof, 0, 0, 0, counter);
  addBox(metal, base, 0, 9.3, 0, 4.8, 0.32, 4.8, roof, 0, 0, 0, counter);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(matte, base, sx * 2.05, 7.95, sz * 2.05, 0.18, 1.6, 0.18, darkWood, 0, 0, 0, counter);
    }
  }
  for (const side of [-1, 1]) {
    addBox(matte, base, 0, 7.2, side * 2.08, 4.3, 0.14, 0.14, darkWood, 0, 0, 0, counter);
    addBox(matte, base, side * 2.08, 7.2, 0, 0.14, 0.14, 4.3, darkWood, 0, 0, 0, counter);
  }
  addBox(matte, base, 0, 6.75, 2.0, 1.0, 0.28, 0.42, sand, 0, 0, 0, counter);
  for (const sx of [-1, 1]) {
    addBeam(matte, base, [sx * 1.7, 0.4, -1.7], [sx * 1.7, 5.8, 1.7], 0.14, 0.14, wood, counter);
  }
  addBeam(metal, base, [-2.02, 0.3, 0.35], [-2.02, 6.35, 0.35], 0.08, 0.08, rgb(0x626a6c), counter);
  addBeam(metal, base, [-2.02, 0.3, -0.35], [-2.02, 6.35, -0.35], 0.08, 0.08, rgb(0x626a6c), counter);
  for (let y = 0.8; y < 6.2; y += 0.65) {
    addBeam(metal, base, [-2.02, y, -0.35], [-2.02, y, 0.35], 0.06, 0.06, rgb(0x6d7476), counter);
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(matte, base, sx * 1.7, 0.28, sz * 1.7, 0.7, 0.56, 0.7, rgb(0x817f75), 0, 0, 0, counter);
    }
  }
  addBox(metal, base, 1.4, 7.15, -1.7, 0.42, 0.42, 0.7, rgb(0x4e5659), 0, 0, 0, counter);
  addSign(signs, base, 0, 7.55, 2.16, 1.5, 0.6, 0, 14);
}

function dressPillar(
  matte: Acc,
  metal: Acc,
  base: THREE.Matrix4,
  seed: number,
  counter: { boxes: number },
): void {
  const trim = rgb(0x939386);
  const dark = rgb(0x67685f);
  addBox(matte, base, 0, 0.18, 0, 2.12, 0.36, 2.12, dark, 0, 0, 0, counter);
  addBox(matte, base, 0, 2.82, 0, 2.12, 0.28, 2.12, trim, 0, 0, 0, counter);
  for (const [x, z] of [[-0.55, 0.35], [0.4, -0.3], [0.25, 0.5]] as const) {
    addBeam(metal, base, [x, 2.95, z], [x + (seed % 2 ? 0.12 : -0.08), 3.45, z], 0.05, 0.05, rgb(0x574838), counter);
  }
  addBox(matte, base, 0, 0.75, 1.07, 1.7, 0.16, 0.05, rgb(0xb3923f), 0, 0, 0, counter);
}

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
    const gx = cx + dx * 11.0;
    const gz = cz + dz * 11.0;
    const gy = sampleHeight(pkg.terrain, gx, gz);
    const yaw = Math.atan2(dx, dz);
    const base = new THREE.Matrix4().makeRotationY(yaw).setPosition(gx, gy, gz);
    const halfSpan = 3.35;
    const poleH = 4.55;
    for (const side of [-1, 1]) {
      addBox(metal, base, side * halfSpan, poleH / 2, 0, 0.16, poleH, 0.16, rgb(0x363d41), 0, 0, 0, counter);
      addBox(matte, base, side * halfSpan, 0.18, 0, 0.5, 0.36, 0.5, rgb(0x817f75), 0, 0, 0, counter);
      addBox(metal, base, side * halfSpan, poleH + 0.08, 0, 0.22, 0.16, 0.22, rgb(0xb3923f), 0, 0, 0, counter);
    }
    addBox(metal, base, 0, 4.45, 0, halfSpan * 2 + 0.2, 0.14, 0.14, rgb(0x363d41), 0, 0, 0, counter);
    const cell = zone.team === 'blue' ? 0 : 1;
    const bannerW = halfSpan * 2 - 0.35;
    addBox(matte, base, 0, 3.78, 0, bannerW + 0.12, 1.08, 0.06, zone.team === 'blue' ? rgb(0x1d3b57) : rgb(0x57201d), 0, 0, 0, counter);
    addSign(signs, base, 0, 3.78, 0.05, bannerW, 0.96, 0, cell);
    addSign(signs, base, 0, 3.78, -0.05, bannerW, 0.96, Math.PI, cell);
    addBox(metal, base, 0, 2.95, 0, 2.3, 0.62, 0.07, rgb(0x232e31), 0, 0, 0, counter);
    addSign(signs, base, 0, 2.95, 0.06, 2.16, 0.54, 0, 2);
    addSign(signs, base, 0, 2.95, -0.06, 2.16, 0.54, Math.PI, 2);
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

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

function buildUvGeometry(acc: UvAcc): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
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
  const wall = newUvAcc();
  const facade = newUvAcc();
  const lit = newUvAcc();
  const signs = newSignAcc();
  const counter = { boxes: 0 };
  const instances = collectInstances(pkg);
  const prefabTints = new Map<string, Rgb>();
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
      case 'house-12x5x10': {
        const enrich = Math.abs(x) <= 118 && Math.abs(z) <= 84;
        const tint = goldenPartTint('house-12x5x10', inst.id, 'concrete');
        dressHouse(matte, metal, wall, facade, lit, signs, base, seed, counter, enrich, tint);
        break;
      }
      case 'warehouse-24x8x16': {
        const enrich = Math.abs(x) <= 100 && Math.abs(z) <= 84;
        const tint = goldenPartTint('warehouse-24x8x16', inst.id, 'concrete');
        dressWarehouse(matte, metal, wall, facade, lit, signs, base, seed, counter, enrich, tint);
        break;
      }
      case 'bunker-10x3.5x8':
        dressBunker(matte, metal, facade, signs, base, seed, counter);
        break;
      case 'container-6x2.6x2.5':
        dressContainer(metal, facade, signs, base, seed, prefabTints.get(inst.id) ?? [0.3, 0.3, 0.3], counter);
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
  const addMesh = (
    acc: Acc,
    name: string,
    material: THREE.Material,
    castShadow: boolean,
    uv = false,
  ): THREE.Mesh | null => {
    const geometry = uv ? buildUvGeometry(acc as UvAcc) : buildGeometry(acc);
    if (!geometry) {
      material.dispose();
      return null;
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(geometry, material);
    return mesh;
  };

  addMesh(
    matte,
    'golden:structures:matte',
    new THREE.MeshStandardMaterial({ name: 'golden:detail-matte', vertexColors: true, roughness: 0.93, metalness: 0.02 }),
    true,
  );
  addMesh(
    metal,
    'golden:structures:metal',
    new THREE.MeshStandardMaterial({ name: 'golden:detail-metal', vertexColors: true, roughness: 0.7, metalness: 0.16, envMapIntensity: 0.12 }),
    true,
  );
  const wallTex = makeGoldenWallTexture();
  addMesh(
    wall,
    'golden:structures:wall',
    new THREE.MeshStandardMaterial({ name: 'golden:detail-wall', vertexColors: true, map: wallTex, roughness: 0.96, metalness: 0 }),
    true,
    true,
  );
  const facadeAtlas = makeGoldenFacadeAtlas();
  addMesh(
    facade,
    'golden:structures:facade',
    new THREE.MeshStandardMaterial({
      name: 'golden:detail-facade',
      vertexColors: true,
      map: facadeAtlas,
      alphaTest: 0.45,
      roughness: 0.72,
      metalness: 0.04,
    }),
    false,
    true,
  );
  addMesh(
    lit,
    'golden:structures:lit',
    new THREE.MeshBasicMaterial({ name: 'golden:detail-lit', vertexColors: true, map: facadeAtlas, alphaTest: 0.45, toneMapped: true, fog: true }),
    false,
    true,
  );
  const signAtlas = buildSignAtlas();
  addMesh(
    signs,
    'golden:structures:signs',
    new THREE.MeshStandardMaterial({
      name: 'golden:detail-signs',
      map: signAtlas,
      roughness: 0.78,
      metalness: 0.05,
      side: THREE.DoubleSide,
    }),
    false,
    true,
  );

  const stats: GoldenStructureStats = {
    matteTriangles: matte.indices.length / 3,
    metalTriangles: metal.indices.length / 3,
    glassTriangles: facade.indices.length / 3 + lit.indices.length / 3,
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
