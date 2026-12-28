import * as THREE from 'three';
import { buildSceneEnvironment } from './scene-dressing';
import { applyTerrainStyle, sampleTerrainColor } from './terrain-style';
import { WORLD_LIGHTING, createWorldLightRig } from './lighting';
import { buildWorld, disposeBuiltWorld } from './chunk-builder';
import { loadTrainingWorldPackageForTests } from '../test/world-fixtures';
import { loadWorldPackageById } from './map-registry';
import { WeaponLayer } from './first-person';
import { createDetailTexture } from './material-batching';

const loadDefaultWorldPackage = loadTrainingWorldPackageForTests;

function maxTriangleEdge(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  const idx = geometry.getIndex();
  let maxEdge = 0;
  const count = idx ? idx.count : pos.count;
  for (let i = 0; i < count; i += 3) {
    const ia = idx ? idx.getX(i) : i;
    const ib = idx ? idx.getX(i + 1) : i + 1;
    const ic = idx ? idx.getX(i + 2) : i + 2;
    for (const [u, v] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ]) {
      const d = Math.hypot(
        pos.getX(u) - pos.getX(v),
        pos.getY(u) - pos.getY(v),
        pos.getZ(u) - pos.getZ(v),
      );
      if (d > maxEdge) maxEdge = d;
    }
  }
  return maxEdge;
}

describe('scene dressing and procedural atmosphere', () => {
  it('builds sky, distant mountains, roads/markings and decorative instances for saltline-2km', async () => {
    const pkg = await loadWorldPackageById('saltline-2km');
    const env = buildSceneEnvironment(pkg);
    try {
      expect(env.stats.sky).toBe(true);
      expect(env.stats.mountains).toBe(true);
      expect(env.stats.outerPlain).toBe(true);
      expect(env.stats.clouds).toBeGreaterThan(0);
      expect(env.stats.roadSegments).toBeGreaterThan(0);
      expect(env.stats.markingDashes).toBeGreaterThan(0);
      expect(env.stats.grassInstances).toBeGreaterThan(0);
      expect(env.stats.rockInstances).toBeGreaterThan(0);

      const byName = new Map<string, THREE.Object3D>();
      env.group.traverse((obj) => {
        if (obj.name) byName.set(obj.name, obj);
      });
      const sky = byName.get('sky:dome') as THREE.Mesh;
      expect(sky).toBeDefined();
      const skyMat = sky.material as THREE.ShaderMaterial;
      expect(skyMat.fragmentShader).toContain('#include <tonemapping_fragment>');
      expect(skyMat.fragmentShader).toContain('#include <colorspace_fragment>');
      expect(skyMat.depthWrite).toBe(false);
      expect(sky.renderOrder).toBeLessThan(0);

      // 标线必须贴合道路（3.2m 虚线），不能出现跨图长三角形回归
      const markings = byName.get('environment:road-markings') as THREE.Mesh;
      expect(markings).toBeDefined();
      expect(maxTriangleEdge(markings.geometry)).toBeLessThan(5);
      const roads = byName.get('environment:roads') as THREE.Mesh;
      expect(maxTriangleEdge(roads.geometry)).toBeLessThan(20);

      // 天空穹顶跟随相机
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(120, 30, -80);
      env.update(camera);
      expect(sky.position.toArray()).toEqual([120, 30, -80]);
    } finally {
      env.dispose();
    }
    expect(env.group.parent).toBeNull();
  });

  it('keeps the legacy 400m map free of mountain ring while still adding sky/roads/dressing', async () => {
    const pkg = loadDefaultWorldPackage();
    const env = buildSceneEnvironment(pkg);
    try {
      expect(env.stats.sky).toBe(true);
      expect(env.stats.mountains).toBe(false);
      expect(env.stats.outerPlain).toBe(false);
      expect(env.stats.roadSegments).toBeGreaterThan(0);
      expect(env.stats.grassInstances).toBeGreaterThan(0);
    } finally {
      env.dispose();
    }
  });

  it('applies procedural terrain vertex colors and world-scale UVs', async () => {
    const pkg = await loadWorldPackageById('saltline-2km');
    const world = buildWorld(pkg);
    try {
      const terrain = world.materialCache.get('terrain')!;
      expect(terrain.vertexColors).toBe(true);
      expect(terrain.map).toBeInstanceOf(THREE.DataTexture);
      expect(terrain.map!.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(terrain.map!.wrapS).toBe(THREE.RepeatWrapping);
      expect(terrain.map!.wrapT).toBe(THREE.RepeatWrapping);

      const tileMesh = world.terrainTiles[0].levels[0].mesh;
      const color = tileMesh.geometry.getAttribute('color');
      const uv = tileMesh.geometry.getAttribute('uv');
      expect(color).toBeDefined();
      expect(color.count).toBe(tileMesh.geometry.getAttribute('position').count);
      // 顶点色有明暗/色相变化，避免纯色平板
      let minR = 1;
      let maxR = 0;
      for (let i = 0; i < color.count; i += 1) {
        minR = Math.min(minR, color.getX(i));
        maxR = Math.max(maxR, color.getX(i));
      }
      expect(maxR - minR).toBeGreaterThan(0.01);
      // UV 按世界尺度平铺（tile 范围 512m => UV 跨度约 512/12）
      let minU = Infinity;
      let maxU = -Infinity;
      for (let i = 0; i < uv.count; i += 1) {
        minU = Math.min(minU, uv.getX(i));
        maxU = Math.max(maxU, uv.getX(i));
      }
      expect(maxU - minU).toBeGreaterThan(10);

      // 不同区域颜色应有差异（草地/压实土/裸土）
      const a = sampleTerrainColor(pkg, -768, -768, 4, 1);
      const b = sampleTerrainColor(pkg, -500, -420, 4, 1);
      const delta =
        Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
      expect(delta).toBeGreaterThan(0.005);

      // 程序化细节贴图可平铺创建且带 sRGB 标记
      const detail = createDetailTexture('concrete');
      expect(detail.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(detail.image.width).toBe(64);
      detail.dispose();
    } finally {
      disposeBuiltWorld(world);
    }
  });

  it('shares world lighting colors with the first-person weapon layer', () => {
    const rig = createWorldLightRig();
    expect(rig.sun.color.getHexString()).toBe(
      new THREE.Color(WORLD_LIGHTING.sunColor).getHexString(),
    );
    expect(rig.hemi.color.getHexString()).toBe(
      new THREE.Color(WORLD_LIGHTING.hemiSky).getHexString(),
    );
    expect(rig.sun.castShadow).toBe(true);
    expect(rig.sun.shadow.camera.right - rig.sun.shadow.camera.left).toBeLessThanOrEqual(200);

    const layer = new WeaponLayer({ model: null });
    try {
      const lights: THREE.Light[] = [];
      layer.scene.traverse((obj) => {
        if ((obj as THREE.Light).isLight) lights.push(obj as THREE.Light);
      });
      const key = lights.find((l) => (l as THREE.DirectionalLight).isDirectionalLight) as
        | THREE.DirectionalLight
        | undefined;
      const fill = lights.find((l) => (l as THREE.HemisphereLight).isHemisphereLight) as
        | THREE.HemisphereLight
        | undefined;
      expect(key).toBeDefined();
      expect(fill).toBeDefined();
      expect(key!.color.getHexString()).toBe(
        new THREE.Color(WORLD_LIGHTING.sunColor).getHexString(),
      );
      expect(fill!.color.getHexString()).toBe(
        new THREE.Color(WORLD_LIGHTING.hemiSky).getHexString(),
      );
      expect(fill!.groundColor.getHexString()).toBe(
        new THREE.Color(WORLD_LIGHTING.hemiGround).getHexString(),
      );
    } finally {
      layer.dispose();
    }
  });

  it('stamps terrain style onto arbitrary geometries', () => {
    const pkg = loadDefaultWorldPackage();
    const geo = new THREE.PlaneGeometry(10, 10, 2, 2);
    geo.rotateX(-Math.PI / 2);
    applyTerrainStyle(geo, pkg);
    expect(geo.getAttribute('color')).toBeDefined();
    const uv = geo.getAttribute('uv');
    // 世界坐标 / 12m
    expect(Math.abs(uv.getX(0))).toBeGreaterThan(0.1);
    geo.dispose();
  });
});
