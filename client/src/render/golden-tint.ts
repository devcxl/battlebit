/**
 * Deterministic per-instance color palette for golden-frontline prefab parts.
 *
 * The shared prefab library stores every building as flat boxes with a single
 * material per part (`concrete` / `wood` / `metal` / `foliage`). For the golden
 * battlefield the chunk builder writes these linear RGB vertex/instance colors
 * (materials are switched to white for golden only) so warehouses, bunkers,
 * houses, containers and trees read as distinct painted structures instead of
 * one repeated grey box. Legacy maps keep the original MaterialPalette path.
 */

export type GoldenTintMaterial = 'concrete' | 'wood' | 'metal' | 'foliage' | 'sand' | 'default';

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Convert an sRGB hex color into linear RGB (matches THREE.Color vertex colors). */
export function hexToLinearRgb(hex: number): [number, number, number] {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

function pick<T>(list: readonly T[], seed: number): T {
  return list[seed % list.length];
}

function shade(rgb: [number, number, number], factor: number): [number, number, number] {
  return [
    Math.min(1.6, rgb[0] * factor),
    Math.min(1.6, rgb[1] * factor),
    Math.min(1.6, rgb[2] * factor),
  ];
}

const CONCRETE_WAREHOUSE = [0xe4e7e8, 0xd6dde0, 0xdcd8ce, 0xc9d2d6].map(hexToLinearRgb);
const CONCRETE_BUNKER = [0xb7bfa9, 0xaab29c, 0xc0b99f, 0x9ea892].map(hexToLinearRgb);
const CONCRETE_HOUSE = [0xeadfc9, 0xe2d6bd, 0xddd3c0, 0xd8d0c2].map(hexToLinearRgb);
const CONCRETE_BARRIER = [0xd4d0c2, 0xc9c6b9, 0xbfc0b4].map(hexToLinearRgb);
const CONCRETE_PILLAR = [0xd8d5c9, 0xccccc0].map(hexToLinearRgb);
const CONCRETE_DEFAULT = [0xd9d7ce, 0xcfcfc5, 0xd5cebd].map(hexToLinearRgb);

const WOOD_HOUSE_ROOF = [0xa65a3c, 0x91503a, 0x8a5a45, 0x7c6352].map(hexToLinearRgb);
const WOOD_TOWER = [0x966b47, 0x846040, 0xa07650].map(hexToLinearRgb);
const WOOD_CRATE = [0xb58a58, 0xa67c4f, 0xc09865].map(hexToLinearRgb);
const WOOD_DEFAULT = [0xa77a4f, 0x936b46].map(hexToLinearRgb);
const WOOD_TRUNK = [0x7a6048, 0x6d543e].map(hexToLinearRgb);

const METAL_WAREHOUSE_ROOF = [0x5e6b72, 0x687680, 0x7a6555, 0x566066].map(hexToLinearRgb);
const METAL_CONTAINERS = [
  0xa14c3a, // rust red
  0x2f6e72, // teal
  0x355c8c, // navy
  0xb08a3e, // ochre
  0x4d6b3f, // olive
  0x7d8790, // steel
  0x8a5636, // burnt orange
].map(hexToLinearRgb);
const METAL_DEFAULT = [0x77828c, 0x6c7780].map(hexToLinearRgb);

const FOLIAGE_PINE = [0x4e7a3f, 0x5c8a46, 0x3f6b3a, 0x6b8a3c, 0x467043].map(hexToLinearRgb);

export function goldenPartTint(
  prefabId: string,
  instanceId: string,
  material: string,
): [number, number, number] {
  const seed = hashString(`${prefabId}:${instanceId}`);
  const kind = (material in { concrete: 1, wood: 1, metal: 1, foliage: 1, sand: 1 }
    ? material
    : 'default') as GoldenTintMaterial;
  const jitter = 0.9 + ((seed >>> 8) % 21) / 100; // 0.90..1.10

  if (kind === 'foliage') return shade(pick(FOLIAGE_PINE, seed >>> 4), 0.92 + (seed % 17) / 100);
  if (kind === 'wood') {
    if (prefabId === 'tree-pine') return pick(WOOD_TRUNK, seed >>> 3);
    if (prefabId === 'house-12x5x10') return pick(WOOD_HOUSE_ROOF, seed);
    if (prefabId === 'watchtower-4x9x4') return shade(pick(WOOD_TOWER, seed), jitter);
    if (prefabId === 'crate-3x1.5x3') return shade(pick(WOOD_CRATE, seed), jitter);
    return shade(pick(WOOD_DEFAULT, seed), jitter);
  }
  if (kind === 'metal') {
    if (prefabId === 'container-6x2.6x2.5') {
      const base = pick(METAL_CONTAINERS, seed >>> 5);
      return shade(base, 0.92 + ((seed >>> 11) % 17) / 100);
    }
    if (prefabId === 'warehouse-24x8x16') return shade(pick(METAL_WAREHOUSE_ROOF, seed), jitter);
    return shade(pick(METAL_DEFAULT, seed), jitter);
  }
  if (kind === 'concrete') {
    if (prefabId === 'warehouse-24x8x16') return shade(pick(CONCRETE_WAREHOUSE, seed), jitter);
    if (prefabId === 'bunker-10x3.5x8') return shade(pick(CONCRETE_BUNKER, seed), jitter);
    if (prefabId === 'house-12x5x10') return shade(pick(CONCRETE_HOUSE, seed), jitter);
    if (prefabId === 'barrier-4x1.2x1') return shade(pick(CONCRETE_BARRIER, seed), jitter);
    if (prefabId === 'pillar-2x3x2') return shade(pick(CONCRETE_PILLAR, seed), jitter);
    return shade(pick(CONCRETE_DEFAULT, seed), jitter);
  }
  if (kind === 'sand') return shade(hexToLinearRgb(0xc9b586), jitter);
  return shade(hexToLinearRgb(0xb8b8b0), jitter);
}
