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

// V3 military low-poly palette: muted, low-saturation plaster/concrete/steel
// with occasional brick/rust accents. Team colors stay on flags/signs only.
const CONCRETE_WAREHOUSE = [0x99958a, 0x8e8c84, 0x9c8f7c, 0x85887f, 0x948a79].map(hexToLinearRgb);
const CONCRETE_BUNKER = [0x7f8577, 0x747a6c, 0x89846f, 0x6d7462, 0x81806e].map(hexToLinearRgb);
const CONCRETE_HOUSE = [0xa69c87, 0x958d7c, 0x9a6d56, 0x8c9190, 0xa89d86, 0x847f71, 0xa39172].map(hexToLinearRgb);
const CONCRETE_BARRIER = [0xa9a59a, 0x9d998f, 0x939087].map(hexToLinearRgb);
const CONCRETE_PILLAR = [0xa19f93, 0x908e84].map(hexToLinearRgb);
const CONCRETE_DEFAULT = [0x969288, 0x8b877d, 0x888374].map(hexToLinearRgb);

const WOOD_HOUSE_ROOF = [0x4e362d, 0x59392f, 0x3e3a35, 0x4a3b2d, 0x3c4042].map(hexToLinearRgb);
const WOOD_TOWER = [0x8c7258, 0x7b624a, 0x987e60].map(hexToLinearRgb);
const WOOD_CRATE = [0xb08f66, 0x9d7f5a, 0xba996c].map(hexToLinearRgb);
const WOOD_DEFAULT = [0xa2845e, 0x8e7250].map(hexToLinearRgb);
const WOOD_TRUNK = [0x6e5c4b, 0x5f4f41].map(hexToLinearRgb);

const METAL_WAREHOUSE_ROOF = [0x5c5a54, 0x67625a, 0x6b5c4e, 0x54524d, 0x615f57].map(hexToLinearRgb);
const METAL_CONTAINERS = [
  0x70473d, // rust brown-red
  0x404a47, // slate green-grey
  0x3d424a, // slate
  0x665c43, // ochre olive
  0x485244, // olive drab
  0x5e6365, // steel grey
  0x5f4d3e, // brown
  0x6b3f35, // dull red
].map(hexToLinearRgb);
const METAL_DEFAULT = [0x8c959b, 0x818b91].map(hexToLinearRgb);

const FOLIAGE_PINE = [0x2c4130, 0x334a36, 0x273b2c, 0x38503a, 0x2f4634].map(hexToLinearRgb);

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
  if (kind === 'sand') return shade(hexToLinearRgb(0xb2a482), jitter);
  return shade(hexToLinearRgb(0xa5a49b), jitter);
}
