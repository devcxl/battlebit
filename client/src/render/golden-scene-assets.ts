/**
 * Golden Frontline CC0 scene assets (Poly Haven, CC0-1.0).
 *
 * Imported through Vite `?url` so the raw files are emitted as fingerprinted
 * static assets and only fetched when the golden scene enhancement lazily
 * starts; they never enter the first-screen JS/CSS entry bundle.
 * Source/license/SHA-256 metadata lives in
 * `client/src/assets/licenses/ASSET_MANIFEST.json`.
 */
import asphaltDiffuse from '../assets/scene/textures/asphalt_02/diffuse.webp?url';
import asphaltNormal from '../assets/scene/textures/asphalt_02/normal.webp?url';
import asphaltArm from '../assets/scene/textures/asphalt_02/arm.webp?url';
import grassDiffuse from '../assets/scene/textures/grass_ground/diffuse.webp?url';
import grassNormal from '../assets/scene/textures/grass_ground/normal.webp?url';
import grassArm from '../assets/scene/textures/grass_ground/arm.webp?url';
import mudDiffuse from '../assets/scene/textures/brown_mud_03/diffuse.webp?url';
import mudNormal from '../assets/scene/textures/brown_mud_03/normal.webp?url';
import mudArm from '../assets/scene/textures/brown_mud_03/arm.webp?url';
import concreteDiffuse from '../assets/scene/textures/concrete_wall_004/diffuse.webp?url';
import concreteNormal from '../assets/scene/textures/concrete_wall_004/normal.webp?url';
import concreteArm from '../assets/scene/textures/concrete_wall_004/arm.webp?url';
import hdriUrl from '../assets/scene/env/qwantani_afternoon_puresky_1k.hdr?url';
import barrierUrl from '../assets/scene/models/barrier.glb?url';
import crateUrl from '../assets/scene/models/crate.glb?url';
import rockUrl from '../assets/scene/models/rock.glb?url';
import shrubUrl from '../assets/scene/models/shrub.glb?url';
import ammoBoxUrl from '../assets/scene/models/ammo_box.glb?url';
import fortWallUrl from '../assets/scene/models/fort_wall.glb?url';

export interface GoldenTextureSetUrls {
  diffuse: string;
  normal: string;
  arm: string;
}

export const GOLDEN_SCENE_ASSETS = {
  textures: {
    asphalt: {
      diffuse: asphaltDiffuse,
      normal: asphaltNormal,
      arm: asphaltArm,
    } satisfies GoldenTextureSetUrls,
    grass: {
      diffuse: grassDiffuse,
      normal: grassNormal,
      arm: grassArm,
    } satisfies GoldenTextureSetUrls,
    mud: {
      diffuse: mudDiffuse,
      normal: mudNormal,
      arm: mudArm,
    } satisfies GoldenTextureSetUrls,
    concrete: {
      diffuse: concreteDiffuse,
      normal: concreteNormal,
      arm: concreteArm,
    } satisfies GoldenTextureSetUrls,
  },
  hdri: hdriUrl,
  models: {
    barrier: barrierUrl,
    crate: crateUrl,
    rock: rockUrl,
    shrub: shrubUrl,
    ammo_box: ammoBoxUrl,
    fort_wall: fortWallUrl,
  },
} as const;

/**
 * Prop PBR texture files emitted next to the GLBs. The GLBs reference the
 * original WebP basenames; the GLTF LoadingManager maps those to Vite's
 * fingerprinted URLs (same-origin https, CSP-safe; no blob fetches).
 */
const propTextureModules = import.meta.glob('../assets/scene/models/tex/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

export const GOLDEN_PROP_TEXTURE_URLS: Record<string, string> = Object.fromEntries(
  Object.entries(propTextureModules).map(([filePath, url]) => [
    filePath.split('/').pop() ?? filePath,
    url,
  ]),
);
