import * as THREE from 'three';
import {
  GoldenSceneOverlay,
  computeGoldenSceneLayout,
  type GoldenSceneLoaders,
} from './golden-scene';
import { createMaterialCache, getWorldMaterial } from './material-batching';
import { buildWorld, disposeBuiltWorld } from './chunk-builder';
import { buildSceneEnvironment, type SceneEnvironment } from './scene-dressing';
import { applyTerrainStyle } from './terrain-style';
import { loadWorldPackageById } from './map-registry';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';
import { sampleHeight, type RenderPackage } from './world-package';

function fakeEnv(): { env: SceneEnvironment; sky: THREE.Mesh; road: THREE.Mesh; roadMat: THREE.MeshStandardMaterial } {
  const group = new THREE.Group();
  const sky = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  sky.name = 'sky:dome';
  group.add(sky);
  const roadMat = new THREE.MeshStandardMaterial({ vertexColors: true });
  roadMat.name = 'environment:road-material';
  const road = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), roadMat);
  road.name = 'environment:roads';
  group.add(road);
  const env: SceneEnvironment = {
    group,
    update: () => {},
    dispose: () => {},
    stats: {
      sky: true,
      mountains: false,
      clouds: 0,
      outerPlain: false,
      roadSegments: 1,
      markingDashes: 0,
      grassInstances: 0,
      rockInstances: 0,
    },
  };
  return { env, sky, road, roadMat };
}

function fakeGltf(): { scene: THREE.Object3D } {
  const scene = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.5, 0.75),
    new THREE.MeshStandardMaterial({ name: 'fake-prop-material' }),
  );
  mesh.name = 'fake-mesh';
  scene.add(mesh);
  return { scene };
}

const okLoaders: GoldenSceneLoaders = {
  loadTexture: async () => new THREE.Texture(),
  loadGltf: async () => fakeGltf(),
  loadHdr: async () => new THREE.Texture(),
};

describe('Golden Frontline CC0 scene layout', () => {
  it('places instanced props aligned to prefab bounds and keeps scatter off spawn/corridor', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const layout = computeGoldenSceneLayout(pkg);
    expect(layout.counts.barrier).toBe(11);
    expect(layout.counts.crate).toBe(8);
    expect(layout.counts.ammo_box).toBe(2);
    expect(layout.counts.fort_wall).toBe(4);
    expect(layout.counts.shrub).toBe(4);
    expect(layout.counts.rock).toBe(4);
    expect(layout.flags).toHaveLength(3);
    expect(layout.smoke).toHaveLength(5);
    expect(layout.flags.map((f) => f.id)).toEqual(['flag:A', 'flag:B', 'flag:C']);
    expect(layout.flags[0].color).toBe(0xa9b0a6);

    // Deterministic across calls.
    const again = computeGoldenSceneLayout(pkg);
    expect(again.props).toEqual(layout.props);

    // Barriers/crates mirror the authoritative prefab instance transforms.
    const barrier = layout.props.find((p) => p.id === 'prop:barrier:lane-barrier-near-w')!;
    expect(barrier.position[0]).toBeCloseTo(-47, 3);
    expect(barrier.position[2]).toBeCloseTo(7, 3);
    const crateInstances = pkg.chunks.flatMap((c) => c.instances).filter((i) => i.prefabId === 'crate-3x1.5x3');
    const crateProps = layout.props.filter((p) => p.kind === 'crate');
    expect(crateProps.length).toBe(8);
    for (const p of crateProps) {
      const nearest = Math.min(...crateInstances.map((i) => Math.hypot(p.position[0] - i.position[0], p.position[2] - i.position[2])));
      expect(nearest).toBeLessThanOrEqual(1.6);
      expect(Math.abs(p.position[1] - sampleHeight(pkg.terrain, p.position[0], p.position[2]))).toBeLessThan(0.75);
    }
    for (const fort of layout.props.filter((p) => p.kind === 'fort_wall')) {
      expect(Math.abs(fort.position[0])).toBeGreaterThan(22);
    }
    for (const scatter of layout.props.filter((p) => p.kind === 'rock' || p.kind === 'shrub')) {
      expect(Math.abs(scatter.position[0])).toBeLessThanOrEqual(190);
      expect(Math.abs(scatter.position[2])).toBeLessThanOrEqual(190);
      if (Math.abs(scatter.position[2]) < 7.5) expect(Math.abs(scatter.position[0])).toBeGreaterThanOrEqual(80);
      for (const cp of pkg.controlPoints) {
        expect(Math.hypot(scatter.position[0] - cp.position[0], scatter.position[2] - cp.position[2])).toBeGreaterThan(
          cp.radius * 0.7,
        );
      }
      for (const zone of pkg.spawnZones) {
        const inside =
          scatter.position[0] >= Math.min(zone.min[0], zone.max[0]) - 11 &&
          scatter.position[0] <= Math.max(zone.min[0], zone.max[0]) + 11 &&
          scatter.position[2] >= Math.min(zone.min[2], zone.max[2]) - 11 &&
          scatter.position[2] <= Math.max(zone.min[2], zone.max[2]) + 11;
        expect(inside).toBe(false);
      }
    }
  });

  it('adds golden terrain splat attribute and world-scale UVs without touching legacy maps', async () => {
    const golden = await loadWorldPackageById('golden-frontline');
    const world = buildWorld(golden);
    try {
      const terrain = world.chunks.find((c) => c.terrainMesh)!.terrainMesh!;
      const geometry = terrain.geometry;
      expect(geometry.getAttribute('aSurf')).toBeDefined();
      expect(geometry.getAttribute('aSurf').count).toBe(geometry.getAttribute('position').count);
      const material = world.materialCache.get('terrain')!;
      expect(material.vertexColors).toBe(true);
      // World-scale UVs on box prefabs for CC0 wall texture tiling.
      const concreteMesh = world.chunks
        .flatMap((c) => c.staticMeshes.concat(c.destructibleMeshes))
        .find((m) => m.name.includes(':concrete:'));
      expect(concreteMesh).toBeDefined();
      const uv = concreteMesh!.geometry.getAttribute('uv');
      let maxU = 0;
      for (let i = 0; i < uv.count; i += 1) maxU = Math.max(maxU, Math.abs(uv.getX(i)));
      expect(maxU).toBeGreaterThan(1);
    } finally {
      disposeBuiltWorld(world);
    }

    // Legacy maps keep the original palette path and no splat attribute.
    const legacy = loadTrainingWorldPackageForTests();
    const probe = new THREE.PlaneGeometry(8, 8, 1, 1);
    applyTerrainStyle(probe, legacy);
    expect(probe.getAttribute('aSurf')).toBeUndefined();
    probe.dispose();
  });

  it('keeps golden scene asset manifest within lazy loading budget shape', async () => {
    const { GOLDEN_SCENE_ASSETS } = await import('./golden-scene-assets');
    expect(GOLDEN_SCENE_ASSETS.hdri).toContain('wasteland_clouds_puresky');
    expect(Object.keys(GOLDEN_SCENE_ASSETS.models).sort()).toEqual(
      ['ammo_box', 'barrier', 'crate', 'fort_wall', 'rock', 'shrub'].sort(),
    );
    expect(GOLDEN_SCENE_ASSETS.textures.grass.diffuse).toMatch(/\.webp/);
  });

  it('enhances golden materials and instanced props when assets load', async () => {
    const pkg: RenderPackage = await loadWorldPackageById('golden-frontline');
    const scene = new THREE.Scene();
    scene.name = 'test-scene';
    scene.background = new THREE.Color(0x112233);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
    hemi.name = 'world:hemi';
    scene.add(hemi);
    scene.fog = new THREE.Fog(0xffffff, 10, 100);
    const { env, sky, roadMat } = fakeEnv();
    const cache = createMaterialCache();
    const terrainMat = getWorldMaterial(cache, 'terrain');
    const concreteMat = getWorldMaterial(cache, 'concrete');
    const overlay = new GoldenSceneOverlay(pkg, {
      scene,
      environment: env,
      worldMaterials: cache,
      loaders: okLoaders,
      pmremFactory: () => ({ texture: new THREE.Texture(), dispose: () => {} }),
    });
    scene.add(overlay.group);
    try {
      await overlay.load();
      const info = overlay.getInfo();
      expect(info.assetsLoaded).toBe(true);
      expect(info.hdri).toBe('loaded');
      expect(info.texturesLoaded).toBe(12);
      expect(info.modelsLoaded).toBe(6);
      expect(info.errors).toEqual([]);
      expect(info.environmentIbl).toBe(true);
      expect(scene.environment).not.toBeNull();
      expect(scene.background).toBeInstanceOf(THREE.Color);
      expect(sky.visible).toBe(true);
      expect(hemi.intensity).toBeGreaterThan(0.5);
      expect(hemi.intensity).toBeLessThanOrEqual(1.5);
      expect(terrainMat.map).not.toBeNull();
      expect(terrainMat.normalMap).not.toBeNull();
      expect(terrainMat.roughnessMap).not.toBeNull();
      expect(terrainMat.roughness).toBe(1);
      expect(concreteMat.map).not.toBeNull();
      expect(roadMat.map).not.toBeNull();
      expect(roadMat.vertexColors).toBe(false);
      expect(terrainMat.vertexColors).toBe(false);
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
        fragmentShader: '#include <common>\nvoid main() {\n#include <map_fragment>\n}',
      };
      terrainMat.onBeforeCompile(shader as never, {} as never);
      expect(shader.uniforms.uMudMap).toBeDefined();
      expect(shader.vertexShader).toContain('attribute float aSurf');
      expect(shader.fragmentShader).toContain('uMudMap');

      const instanced: THREE.InstancedMesh[] = [];
      overlay.group.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) instanced.push(o as THREE.InstancedMesh);
      });
      // 6 prop kinds, each one instanced mesh (fake GLB has one material).
      expect(instanced).toHaveLength(6);
      const byName = new Map(instanced.map((m) => [m.name, m]));
      expect(byName.get('golden:barrier:fake-mesh')!.count).toBe(11);
      expect(byName.get('golden:crate:fake-mesh')!.count).toBe(8);
      expect(byName.get('golden:fort_wall:fake-mesh')!.count).toBe(4);
      expect(overlay.group.getObjectByName('flag-cloth:flag:A')).toBeDefined();
      expect(overlay.group.getObjectByName('golden:smoke:0:0')).toBeDefined();
      overlay.update(0.1);
    } finally {
      overlay.dispose();
      for (const mat of cache.values()) {
        mat.map?.dispose();
        mat.dispose();
      }
      expect(sky.visible).toBe(true);
      expect(scene.environment).toBeNull();
      expect(scene.background).toBeInstanceOf(THREE.Color);
    }
  });

  it('falls back to procedural scene without throwing when CC0 assets fail', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x223344);
    const { env, sky } = fakeEnv();
    const failing: GoldenSceneLoaders = {
      loadTexture: async () => {
        throw new Error('tex 404');
      },
      loadGltf: async () => {
        throw new Error('glb 404');
      },
      loadHdr: async () => {
        throw new Error('hdr 404');
      },
    };
    const overlay = new GoldenSceneOverlay(pkg, {
      scene,
      environment: env,
      worldMaterials: createMaterialCache(),
      loaders: failing,
    });
    scene.add(overlay.group);
    try {
      await overlay.load();
      const info = overlay.getInfo();
      expect(info.assetsLoaded).toBe(true);
      expect(info.hdri).toBe('fallback');
      expect(info.texturesFailed).toBe(12);
      expect(info.modelsFailed).toBe(6);
      expect(info.errors.length).toBeGreaterThanOrEqual(18);
      expect(sky.visible).toBe(true);
      expect(scene.environment).toBeNull();
      expect(scene.background).toBeInstanceOf(THREE.Color);
      const instanced: THREE.Object3D[] = [];
      overlay.group.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) instanced.push(o);
      });
      expect(instanced).toHaveLength(0);
      // Pure procedural flags/smoke still exist.
      expect(overlay.group.getObjectByName('flag-pole:flag:A')).toBeDefined();
    } finally {
      overlay.dispose();
    }
  });

  it('keeps diffuse textures and HDRI sky but skips IBL/normal maps on the low tier', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const scene = new THREE.Scene();
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1.25);
    hemi.name = 'world:hemi';
    scene.add(hemi);
    const { env, sky, roadMat } = fakeEnv();
    const cache = createMaterialCache();
    const terrainMat = getWorldMaterial(cache, 'terrain');
    const concreteMat = getWorldMaterial(cache, 'concrete');
    const overlay = new GoldenSceneOverlay(pkg, {
      scene,
      environment: env,
      worldMaterials: cache,
      loaders: okLoaders,
      lowTier: () => true,
    });
    scene.add(overlay.group);
    try {
      await overlay.load();
      const info = overlay.getInfo();
      expect(info.hdri).toBe('skipped');
      expect(info.texturesLoaded).toBe(4);
      expect(info.environmentIbl).toBe(false);
      expect(scene.environment).toBeNull();
      expect(scene.background).toBeNull();
      expect(sky.visible).toBe(true);
      expect(hemi.intensity).toBeLessThan(1.5);
      expect(hemi.intensity).toBeGreaterThan(0.5);
      expect(terrainMat.map).not.toBeNull();
      expect(terrainMat.normalMap).toBeNull();
      expect(terrainMat.roughnessMap).toBeNull();
      expect(concreteMat.map).not.toBeNull();
      expect(concreteMat.normalMap).toBeNull();
      expect(roadMat.map).not.toBeNull();
      expect(roadMat.normalMap).toBeNull();
      expect(terrainMat.onBeforeCompile).toBeTypeOf('function');
    } finally {
      overlay.dispose();
    }
  });

  it('builds merged structure dressing with signage and gate banners on every tier', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const { buildGoldenStructures } = await import('./golden-structures');
    const structures = buildGoldenStructures(pkg);
    try {
      const names = structures.group.children.map((c) => c.name);
      expect(names).toEqual([
        'golden:structures:matte',
        'golden:structures:metal',
        'golden:structures:wall',
        'golden:structures:facade',
        'golden:structures:lit',
        'golden:structures:signs',
      ]);
      expect(structures.stats.boxes).toBeGreaterThan(1500);
      expect(structures.stats.matteTriangles).toBeGreaterThan(8000);
      expect(structures.stats.signTriangles).toBeGreaterThan(100);
      const signs = structures.group.getObjectByName('golden:structures:signs') as THREE.Mesh;
      const mat = signs.material as THREE.MeshStandardMaterial;
      expect(mat.map).toBeInstanceOf(THREE.DataTexture);
      expect(mat.map!.colorSpace).toBe(THREE.SRGBColorSpace);
      const stats = structures.stats;
      const overlay = new GoldenSceneOverlay(pkg, { loaders: okLoaders, lowTier: () => true });
      // Structures are added in the constructor so low tier keeps the visual skeleton.
      expect(overlay.group.getObjectByName('golden:structures:matte')).toBeDefined();
      expect(stats.glassTriangles).toBeGreaterThan(1000);
      overlay.dispose();
    } finally {
      structures.dispose();
    }
  });

  it('builds dense procedural battlefield dressing with craters, trees, wrecks and outer ring', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const { buildGoldenBattlefield } = await import('./golden-battlefield');
    const field = buildGoldenBattlefield(pkg);
    try {
      const names = field.group.children.map((c) => c.name);
      expect(names).toEqual([
        'golden:battlefield:matte',
        'golden:battlefield:metal',
        'golden:battlefield:foliage',
        'golden:battlefield:decal',
        'golden:battlefield:emissive',
      ]);
      expect(field.stats.craters).toBeGreaterThanOrEqual(20);
      expect(field.stats.trees).toBeGreaterThan(200);
      expect(field.stats.wrecks).toBeGreaterThanOrEqual(8);
      expect(field.stats.poles).toBeGreaterThanOrEqual(10);
      expect(field.stats.farBuildings).toBeGreaterThanOrEqual(40);
      expect(field.stats.sandbagClusters).toBeGreaterThan(10);
      expect(field.stats.bushes).toBeGreaterThan(100);
      expect(field.stats.triangles).toBeGreaterThan(20000);
      expect(field.stats.triangles).toBeLessThan(80000);
      // Deterministic across calls.
      const again = buildGoldenBattlefield(pkg);
      expect(again.stats.triangles).toBe(field.stats.triangles);
      again.dispose();
    } finally {
      field.dispose();
    }
    // Overlay carries the battlefield on every tier (including low).
    const overlay = new GoldenSceneOverlay(pkg, { loaders: okLoaders, lowTier: () => true });
    expect(overlay.group.getObjectByName('golden:battlefield:matte')).toBeDefined();
    overlay.dispose();
  });

  it('locks the golden lighting rig override and restores on dispose', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 2.6);
    sun.name = 'world:sun';
    const hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1.25);
    hemi.name = 'world:hemi';
    scene.add(sun, hemi);
    scene.fog = new THREE.Fog(0xffffff, 10, 100);
    const { env } = fakeEnv();
    const renderer = { toneMappingExposure: 1, capabilities: { getMaxAnisotropy: () => 4 } } as unknown as THREE.WebGLRenderer;
    const overlay = new GoldenSceneOverlay(pkg, {
      renderer,
      scene,
      environment: env,
      worldMaterials: createMaterialCache(),
      loaders: okLoaders,
      pmremFactory: () => ({ texture: new THREE.Texture(), dispose: () => {} }),
    });
    try {
      await overlay.load();
      expect(overlay.getSunOffset()).toEqual([96, 136, 82]);
      expect(sun.color.getHex()).toBe(0xfff1db);
      expect(sun.intensity).toBeGreaterThan(4);
      expect(sun.shadow.camera.right).toBeGreaterThanOrEqual(80);
      expect(hemi.intensity).toBeLessThan(1.0);
      expect(renderer.toneMappingExposure).toBeGreaterThan(1);
      expect(scene.fog.near).toBe(115);
    } finally {
      overlay.dispose();
    }
    expect(sun.intensity).toBe(2.6);
    expect(hemi.intensity).toBe(1.25);
    expect(renderer.toneMappingExposure).toBe(1);
    expect(scene.fog.near).toBe(10);
  });

  it('tints golden prefab parts through vertex colors without touching legacy palette', async () => {
    const golden = await loadWorldPackageById('golden-frontline');
    const world = buildWorld(golden);
    try {
      const concrete = world.materialCache.get('concrete')!;
      expect(concrete.vertexColors).toBe(true);
      const concreteMesh = world.chunks
        .flatMap((c) => c.staticMeshes.concat(c.destructibleMeshes))
        .find((m) => m.name.includes(':concrete:'));
      expect(concreteMesh).toBeDefined();
      const color = concreteMesh!.geometry.getAttribute('color');
      expect(color).toBeDefined();
      expect(color.count).toBe(concreteMesh!.geometry.getAttribute('position').count);
      let minR = 2;
      let maxR = 0;
      for (let i = 0; i < color.count; i += 1) {
        minR = Math.min(minR, color.getX(i));
        maxR = Math.max(maxR, color.getX(i));
      }
      expect(maxR - minR).toBeGreaterThan(0.1);
      const containers = world.chunks
        .flatMap((c) => c.staticMeshes.concat(c.destructibleMeshes))
        .filter((m) => m.name.includes(':metal:'));
      const metalColors = new Set<string>();
      for (const mesh of containers) {
        const attr = mesh.geometry.getAttribute('color');
        if (!attr) continue;
        for (let i = 0; i < Math.min(attr.count, 24); i += 1) {
          metalColors.add(`${attr.getX(i).toFixed(2)}:${attr.getY(i).toFixed(2)}:${attr.getZ(i).toFixed(2)}`);
        }
      }
      expect(metalColors.size).toBeGreaterThan(2);
    } finally {
      disposeBuiltWorld(world);
    }
    const legacy = loadTrainingWorldPackageForTests();
    const legacyWorld = buildWorld(legacy);
    try {
      const legacyConcrete = legacyWorld.materialCache.get('concrete')!;
      expect(legacyConcrete.vertexColors).toBe(false);
      expect(legacyConcrete.color.getHex()).toBe(0x9a9c98);
    } finally {
      disposeBuiltWorld(legacyWorld);
    }
  });

  it('adds golden road edge lines, spawn crossings and capture ring markings', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const env = buildSceneEnvironment(pkg);
    try {
      expect(env.stats.markingDashes).toBeGreaterThan(100);
      const markings = env.group.getObjectByName('environment:road-markings') as THREE.Mesh;
      expect(markings.geometry.getAttribute('color')).toBeDefined();
      expect(markings.geometry.getAttribute('position').count).toBeGreaterThan(400);
    } finally {
      env.dispose();
    }
  });

  it('keeps procedural scene-dressing compatible with golden roads uv', async () => {
    const pkg = await loadWorldPackageById('golden-frontline');
    const env = buildSceneEnvironment(pkg);
    try {
      const roads = env.group.getObjectByName('environment:roads') as THREE.Mesh;
      expect(roads).toBeDefined();
      expect(roads.geometry.getAttribute('uv')).toBeDefined();
      const mat = roads.material as THREE.MeshStandardMaterial;
      expect(mat.name).toBe('environment:road-material');
      expect(mat.vertexColors).toBe(true);
    } finally {
      env.dispose();
    }
  });
});
