import * as THREE from 'three';

/**
 * Self-made procedural textures for golden-frontline V3 (no external assets).
 * - wall tile: low-contrast neutral plaster/concrete with formwork seams, rain
 *   streaks and chipped patches (sRGB, 256px, tileable).
 * - facade atlas: 4x4 cells of painted windows / doors / shutters / vents with
 *   alpha cut-outs so wall colour shows around openings (512px, sRGB).
 */

function hash2(x: number, y: number): number {
  let h = Math.imul(x + 31, 374761393) + Math.imul(y + 17, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function tileNoise(x: number, y: number, period: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const w = (v: number) => ((v % period) + period) % period;
  const a = hash2(w(ix), w(iy));
  const b = hash2(w(ix + 1), w(iy));
  const c = hash2(w(ix), w(iy + 1));
  const d = hash2(w(ix + 1), w(iy + 1));
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

export function makeGoldenWallTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      // Clean medium-value plaster: fine grain + panel seams + thin rain
      // streaks (no large camo-like blobs that read as painted ovals).
      const fine =
        tileNoise(u * 24, v * 24, 24) * 0.45 +
        tileNoise(u * 64, v * 64, 64) * 0.35 +
        tileNoise(u * 128, v * 128, 128) * 0.2;
      const grit = hash2(x, y);
      let tone = 0.75 + (fine - 0.5) * 0.075 + (grit - 0.5) * 0.055;
      // Recessed formwork panel seams.
      if (x % 128 === 0 || x % 128 === 1) tone *= 0.86;
      if (y % 64 === 0 || y % 64 === 1) tone *= 0.9;
      // Thin vertical rain streaks from the seams.
      const streak = tileNoise(u * 48, v * 1.6, 48);
      if (streak > 0.78) tone *= 0.92;
      const streak2 = tileNoise(u * 36 + 11, v * 1.2, 36);
      if (streak2 > 0.84) tone *= 0.9;
      // Slight bottom-of-panel grime and sparse aggregate specks.
      if (v > 0.94) tone *= 0.9;
      if (grit > 0.94) tone *= 0.84;
      const c = Math.max(0, Math.min(255, Math.round(tone * 255)));
      const idx = (y * size + x) * 4;
      data[idx] = c;
      data[idx + 1] = Math.round(c * 0.99);
      data[idx + 2] = Math.round(c * 0.965);
      data[idx + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'golden:wall-tile-v3';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export const FACADE_COLS = 4;
export const FACADE_ROWS = 4;
export const FACADE_CELL = 128;

export interface FacadeCellInfo {
  col: number;
  row: number;
}

/** Cell indices in the facade atlas. */
export const FACADE = {
  windowDark: 0,
  windowShutter: 1,
  windowBroken: 2,
  windowLit: 3,
  door: 4,
  shutterDoor: 5,
  shopfront: 6,
  stripWindow: 7,
  brick: 8,
  vent: 9,
  boarded: 10,
  shutterBlue: 11,
  darkOpening: 12,
  garage: 13,
  grime: 14,
  tag: 15,
} as const;

export function facadeCell(index: number): FacadeCellInfo {
  return { col: index % FACADE_COLS, row: Math.floor(index / FACADE_COLS) };
}

export function makeGoldenFacadeAtlas(): THREE.DataTexture {
  const W = FACADE_COLS * FACADE_CELL;
  const H = FACADE_ROWS * FACADE_CELL;
  const data = new Uint8Array(W * H * 4);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255): void => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    data[i] = Math.max(0, Math.min(255, r));
    data[i + 1] = Math.max(0, Math.min(255, g));
    data[i + 2] = Math.max(0, Math.min(255, b));
    data[i + 3] = Math.max(0, Math.min(255, a));
  };

  const cellRect = (cell: number) => {
    const ox = (cell % FACADE_COLS) * FACADE_CELL;
    const oy = Math.floor(cell / FACADE_COLS) * FACADE_CELL;
    const fill = (
      x0: number, y0: number, x1: number, y1: number,
      r: number, g: number, b: number, a = 255,
    ): void => {
      for (let y = Math.round(Math.min(y0, y1)); y < Math.round(Math.max(y0, y1)); y += 1) {
        for (let x = Math.round(Math.min(x0, x1)); x < Math.round(Math.max(x0, x1)); x += 1) {
          put(ox + x, oy + y, r, g, b, a);
        }
      }
    };
    return { ox, oy, fill };
  };

  // Helper: framed glass window with reflection gradient, mullions and sill.
  const drawWindow = (
    cell: number,
    opts: {
      frame: [number, number, number];
      glass: [number, number, number];
      lit?: [number, number, number];
      shutters?: [number, number, number] | null;
      broken?: boolean;
      boarded?: boolean;
    },
  ): void => {
    const { fill } = cellRect(cell);
    const f = opts.frame;
    const g = opts.glass;
    // Frame + surround (opaque).
    fill(4, 8, 124, 120, f[0], f[1], f[2]);
    fill(9, 13, 119, 113, 34, 36, 38); // dark reveal
    if (opts.lit) {
      const l = opts.lit;
      for (let y = 15; y < 111; y += 1) {
        for (let x = 11; x < 117; x += 1) {
          const t = (y - 15) / 96;
          const curtain = (x > 20 && x < 42) || (x > 86 && x < 108) ? 0.86 : 1;
          put(
            (cell % FACADE_COLS) * FACADE_CELL + x,
            Math.floor(cell / FACADE_COLS) * FACADE_CELL + y,
            Math.round(l[0] * (1.05 - t * 0.25) * curtain),
            Math.round(l[1] * (1.0 - t * 0.28) * curtain),
            Math.round(l[2] * (0.9 - t * 0.3) * curtain),
          );
        }
      }
    } else {
      for (let y = 15; y < 111; y += 1) {
        for (let x = 11; x < 117; x += 1) {
          const t = (y - 15) / 96;
          const glint = x > 24 && x < 44 && y > 30 && y < 96 ? 18 : 0;
          const glint2 = x > 52 && x < 60 && y > 22 && y < 96 ? 10 : 0;
          put(
            (cell % FACADE_COLS) * FACADE_CELL + x,
            Math.floor(cell / FACADE_COLS) * FACADE_CELL + y,
            Math.round(g[0] * (1.25 - t * 0.5) + glint + glint2),
            Math.round(g[1] * (1.25 - t * 0.5) + glint + glint2),
            Math.round(g[2] * (1.3 - t * 0.45) + glint + glint2),
          );
        }
      }
    }
    // Mullions (frame cross).
    fill(60, 14, 68, 112, f[0], f[1], f[2]);
    fill(11, 58, 117, 66, f[0], f[1], f[2]);
    // Upper transom bar.
    fill(11, 15, 117, 20, f[0], f[1], f[2]);
    // Sill ledge.
    fill(0, 116, 128, 126, Math.round(f[0] * 0.92), Math.round(f[1] * 0.92), Math.round(f[2] * 0.9));
    fill(2, 112, 126, 118, Math.round(f[0] * 0.72), Math.round(f[1] * 0.72), Math.round(f[2] * 0.7));
    if (opts.shutters) {
      const s = opts.shutters;
      for (const [x0, x1] of [[0, 16], [112, 128]] as const) {
        fill(x0, 12, x1, 116, s[0], s[1], s[2]);
        for (let y = 18; y < 112; y += 8) {
          fill(x0 + 2, y, x1 - 2, y + 2, Math.round(s[0] * 0.72), Math.round(s[1] * 0.72), Math.round(s[2] * 0.72));
        }
      }
    }
    if (opts.broken) {
      // Dark cracked hole + tape cross.
      fill(30, 30, 92, 90, 14, 16, 18);
      fill(36, 36, 86, 84, 8, 9, 11);
      fill(20, 56, 110, 62, 150, 140, 118, 255);
    }
    if (opts.boarded) {
      fill(10, 24, 118, 42, 126, 100, 66);
      fill(10, 54, 118, 70, 108, 84, 54);
      fill(10, 84, 118, 100, 126, 100, 66);
    }
  };

  const frameCream: [number, number, number] = [176, 168, 152];
  const frameGrey: [number, number, number] = [116, 120, 118];
  const glass: [number, number, number] = [52, 72, 86];

  drawWindow(FACADE.windowDark, { frame: frameCream, glass });
  drawWindow(FACADE.windowShutter, { frame: frameCream, glass, shutters: [82, 100, 92] });
  drawWindow(FACADE.windowBroken, { frame: frameGrey, glass, broken: true });
  drawWindow(FACADE.windowLit, {
    frame: frameCream,
    glass,
    lit: [236, 190, 116],
  });
  drawWindow(FACADE.boarded, { frame: frameGrey, glass, boarded: true });

  // Door: frame + panelled wood leaf + handle.
  {
    const { fill } = cellRect(FACADE.door);
    fill(8, 2, 120, 126, 120, 112, 96);
    fill(14, 8, 114, 126, 72, 52, 38);
    fill(20, 16, 56, 68, 86, 62, 44);
    fill(72, 16, 108, 68, 86, 62, 44);
    fill(20, 76, 56, 120, 78, 56, 40);
    fill(72, 76, 108, 120, 78, 56, 40);
    fill(100, 70, 108, 84, 190, 172, 120);
  }
  // Metal roll-up shutter.
  {
    const { fill } = cellRect(FACADE.shutterDoor);
    fill(4, 4, 124, 124, 92, 98, 100);
    for (let y = 8; y < 122; y += 9) {
      fill(8, y, 120, y + 3, 62, 68, 70);
    }
    fill(4, 108, 124, 120, 170, 145, 58);
    for (let x = 8; x < 120; x += 20) {
      fill(x, 108, x + 10, 120, 34, 36, 36);
    }
  }
  // Shopfront glass (wide storefront panes, awning strip above).
  {
    const { fill } = cellRect(FACADE.shopfront);
    fill(2, 8, 126, 126, 74, 68, 58);
    for (let p = 0; p < 3; p += 1) {
      const x0 = 8 + p * 40;
      fill(x0, 30, x0 + 34, 118, 46, 64, 76);
      for (let y = 30; y < 118; y += 1) {
        fill(x0, y, x0 + 34, y + 1, Math.round(46 * (1.15 - (y - 30) / 140)), Math.round(64 * (1.1 - (y - 30) / 160)), Math.round(76 * 1.1));
      }
      fill(x0 + 4, 38, x0 + 12, 82, 86, 104, 112);
    }
    fill(4, 14, 124, 28, 74, 68, 58);
    fill(6, 20, 122, 26, 42, 48, 50);
  }
  // Industrial strip window (clerestory).
  {
    const { fill } = cellRect(FACADE.stripWindow);
    fill(2, 24, 126, 104, 72, 78, 80);
    fill(6, 30, 122, 98, 46, 62, 72);
    for (let x = 6; x < 122; x += 24) {
      fill(x, 30, x + 4, 98, 100, 106, 106);
      fill(x + 8, 40, x + 16, 88, 74, 92, 104);
    }
    fill(2, 98, 126, 106, 94, 98, 96);
  }
  // Brick patch (opaque).
  {
    const { fill } = cellRect(FACADE.brick);
    fill(0, 0, 128, 128, 128, 82, 64);
    for (let y = 0; y < 128; y += 16) {
      for (let x = 0; x < 128; x += 32) {
        const off = (y / 16) % 2 === 0 ? 0 : 16;
        const tone = 0.86 + hash2(x * 3 + 1, y * 5 + 7) * 0.25;
        fill(x + off + 1, y + 1, x + off + 31, y + 15, Math.round(138 * tone), Math.round(88 * tone), Math.round(68 * tone));
      }
    }
    fill(0, 0, 128, 3, 88, 84, 74);
  }
  // Wall vent grille.
  {
    const { fill } = cellRect(FACADE.vent);
    fill(22, 38, 106, 92, 74, 80, 80);
    fill(28, 44, 100, 86, 40, 44, 46);
    for (let y = 48; y < 86; y += 7) fill(30, y, 98, y + 3, 92, 98, 96);
  }
  // Alternate shutter colour.
  drawWindow(FACADE.shutterBlue, { frame: frameGrey, glass, shutters: [86, 96, 104] });
  // Dark opening (blast doorway / garage mouth).
  {
    const { fill } = cellRect(FACADE.darkOpening);
    fill(10, 4, 118, 126, 70, 72, 68);
    fill(18, 12, 110, 126, 18, 20, 22);
  }
  // Large garage door (panel slats).
  {
    const { fill } = cellRect(FACADE.garage);
    fill(2, 4, 126, 126, 86, 84, 78);
    for (let y = 8; y < 122; y += 14) {
      fill(6, y, 122, y + 4, 56, 58, 56);
      fill(6, y + 8, 122, y + 12, 100, 98, 90);
    }
  }
  // Grime/plaster patch (opaque, neutral so vertex tint carries wall colour).
  {
    const { fill } = cellRect(FACADE.grime);
    fill(0, 0, 128, 128, 150, 146, 136);
    for (let y = 0; y < 128; y += 1) {
      for (let x = 0; x < 128; x += 1) {
        const n = tileNoise(x * 0.07, y * 0.07, 256) * 0.15 + hash2(x, y) * 0.08;
        const shade = 0.8 + n;
        if (x < 10 || y < 10 || x > 118 || y > 118) continue;
        fill(x, y, x + 1, y + 1, Math.round(154 * shade), Math.round(148 * shade), Math.round(136 * shade));
      }
    }
  }
  // Painted tag / graffiti panel (opaque).
  {
    const { fill } = cellRect(FACADE.tag);
    fill(0, 0, 128, 128, 146, 140, 128);
    fill(18, 46, 44, 62, 148, 66, 54);
    fill(40, 30, 52, 86, 148, 66, 54);
    fill(48, 36, 86, 48, 148, 66, 54);
    fill(78, 34, 86, 84, 148, 66, 54);
    fill(88, 58, 112, 70, 60, 64, 66);
    fill(26, 74, 66, 82, 60, 64, 66);
  }

  const texture = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  texture.name = 'golden:facade-atlas-v3';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
