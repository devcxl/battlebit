import * as THREE from 'three';
import {
  RIFLE_MUZZLE_Z,
  RIFLE_TARGET_LENGTH,
  RIFLE_TOP_Y,
  prepareRifleHands,
  type RifleHandsSource,
} from './first-person-gltf';
import { WeaponLayer } from './first-person';

function buildSyntheticRifleSource(): RifleHandsSource {
  const scene = new THREE.Group();
  scene.name = 'Scene';
  const bone = new THREE.Object3D();
  bone.name = 'Bone';
  scene.add(bone);
  // Raw dimensions approximate the CC0 GLB (length ~9 units along Z, gun + hands).
  const gunGeo = new THREE.BoxGeometry(1.1, 4.3, 8.0);
  gunGeo.translate(0, 1.9, -2.0);
  const gun = new THREE.Mesh(
    gunGeo,
    new THREE.MeshStandardMaterial({ name: 'GunMaterial', color: 0x070707 }),
  );
  gun.name = 'Gun';
  scene.add(gun);
  const furnitureGeo = new THREE.BoxGeometry(0.8, 1.0, 3.0);
  furnitureGeo.translate(0, 0.5, -1.5);
  const furniture = new THREE.Mesh(
    furnitureGeo,
    new THREE.MeshStandardMaterial({ name: 'GunWood', color: 0x624732 }),
  );
  furniture.name = 'Gun_1';
  scene.add(furniture);
  const handGeo = new THREE.BoxGeometry(1.8, 1.2, 2.4);
  handGeo.translate(0.9, -0.2, 0.2);
  const hands = new THREE.Mesh(
    handGeo,
    new THREE.MeshStandardMaterial({ name: 'HandMaterial', color: 0xdab77e }),
  );
  hands.name = 'Hand1';
  scene.add(hands);
  const fire = new THREE.AnimationClip('fire', 0.3, [
    new THREE.VectorKeyframeTrack('Bone.position', [0, 0.15, 0.3], [0, 0, 0, 0, 0.4, 0, 0, 0, 0]),
  ]);
  return { scene, animations: [fire] };
}

describe('CC0 first-person rifle GLB preparation', () => {
  it('normalizes bounds/orientation, upgrades PBR materials and exposes fire clip', () => {
    const prepared = prepareRifleHands(buildSyntheticRifleSource());
    try {
      const { min, max } = prepared.bounds;
      expect(max[2] - min[2]).toBeCloseTo(RIFLE_TARGET_LENGTH, 3);
      expect(min[2]).toBeCloseTo(RIFLE_MUZZLE_Z, 4);
      expect(max[1]).toBeCloseTo(RIFLE_TOP_Y, 4);
      // Barrel points toward -Z and the gun stays centered near x=0.
      expect(min[0]).toBeLessThan(0);
      expect(max[0]).toBeGreaterThan(0);
      expect(prepared.meshCount).toBe(3);
      expect(prepared.vertexCount).toBeGreaterThan(0);
      expect(prepared.triangleCount).toBeGreaterThan(0);
      expect(prepared.animations).toEqual(['fire']);
      expect(prepared.fireClipName).toBe('fire');
      expect(prepared.materials).toEqual(
        expect.arrayContaining([
          'first-person:gltf-gunmetal',
          'first-person:gltf-polymer',
          'first-person:gltf-glove',
        ]),
      );
      const meshes: THREE.Mesh[] = [];
      prepared.root.traverse((object) => {
        if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh);
      });
      for (const mesh of meshes) {
        const material = mesh.material as THREE.MeshStandardMaterial;
        expect(material.isMeshStandardMaterial).toBe(true);
        expect(mesh.frustumCulled).toBe(false);
        if (material.name.includes('gunmetal')) {
          expect(material.metalness).toBeGreaterThan(0.25);
          expect(material.roughness).toBeLessThan(0.5);
        }
      }
      expect(prepared.triggerFire()).toBe(true);
    } finally {
      prepared.dispose();
    }
  });
});

describe('WeaponLayer CC0 GLB integration', () => {
  it('lazily loads the rifle asset, plays fire animation and mounts over procedural fallback', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      enableGltf: true,
      gltfSource: async () => buildSyntheticRifleSource(),
    });
    try {
      expect(layer.getAnimationDebug().gltf.enabled).toBe(true);
      expect(layer.getAnimationDebug().gltf.loaded).toBe(false);
      expect(layer.mesh.geometry).toBe(layer.geometry);

      const ok = await layer.loadRifleAsset();
      expect(ok).toBe(true);
      const debug = layer.getAnimationDebug();
      expect(debug.gltf).toMatchObject({
        loaded: true,
        active: true,
        failed: false,
        fireClip: 'fire',
        meshCount: 3,
      });
      expect(debug.gltf.triangleCount).toBeGreaterThan(0);
      const root = layer.mesh.getObjectByName('first-person:gltf-rifle');
      expect(root).toBeDefined();
      expect(layer.mesh.geometry.getAttribute('position')).toBeUndefined();

      // Fire triggers the GLB AnimationMixer clip in addition to procedural kick.
      layer.notifyFire();
      expect(layer.getAnimationDebug().muzzleVisible).toBe(true);
      layer.update(0.1);
      const bone = root!.getObjectByName('Bone');
      expect(bone?.position.y).toBeGreaterThan(0.05);

      // Weapon switch to pistol restores procedural pistol/hands; switching back remounts GLB.
      layer.setWeaponId('desert_eagle');
      expect(layer.getAnimationDebug().gltf.active).toBe(false);
      expect(layer.mesh.geometry).toBe(layer.geometry);
      expect(layer.getAnimationDebug().hands.visible).toBe(true);
      layer.setWeaponId('m4a1');
      expect(layer.getAnimationDebug().gltf.active).toBe(true);
      expect(layer.mesh.geometry.getAttribute('position')).toBeUndefined();
    } finally {
      layer.dispose();
    }
  });

  it('keeps ADS clear of the screen centre with the GLB mounted', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      aspect: 16 / 9,
      weaponId: 'm4a1',
      enableGltf: true,
      gltfSource: async () => buildSyntheticRifleSource(),
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      const root = layer.mesh.getObjectByName('first-person:gltf-rifle')!;
      expect(root.visible).toBe(true);
      layer.setAiming(true, { immediate: true });
      layer.update(0.2);
      layer.mesh.updateMatrixWorld(true);
      layer.camera.updateMatrixWorld(true);
      layer.camera.updateProjectionMatrix();
      const v = new THREE.Vector3();
      let maxNdcY = -Infinity;
      let minNdcX = Infinity;
      let maxNdcX = -Infinity;
      root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i += 1) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
            .applyMatrix4(mesh.matrixWorld)
            .project(layer.camera);
          maxNdcY = Math.max(maxNdcY, v.y);
          minNdcX = Math.min(minNdcX, v.x);
          maxNdcX = Math.max(maxNdcX, v.x);
        }
      });
      // Entire rifle/hands rig sits below the view centre (crosshair unobstructed).
      expect(maxNdcY).toBeLessThan(-0.02);
      expect(minNdcX).toBeGreaterThan(-1.5);
      expect(maxNdcX).toBeLessThan(1.5);

      // Hip keeps the weapon on the lower/right side, not centered on the crosshair.
      layer.setAiming(false, { immediate: true });
      layer.update(0.1);
      layer.mesh.updateMatrixWorld(true);
      let hipMaxY = -Infinity;
      let hipMinX = Infinity;
      root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i += 1) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
            .applyMatrix4(mesh.matrixWorld)
            .project(layer.camera);
          hipMaxY = Math.max(hipMaxY, v.y);
          hipMinX = Math.min(hipMinX, v.x);
        }
      });
      expect(hipMaxY).toBeLessThan(0.6);
      expect(hipMinX).toBeGreaterThan(-0.1);
    } finally {
      layer.dispose();
    }
  });

  it('falls back to procedural weapon/hands when GLB loading fails', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      enableGltf: true,
      gltfSource: async () => {
        throw new Error('network 404');
      },
    });
    try {
      const ok = await layer.loadRifleAsset();
      expect(ok).toBe(false);
      const debug = layer.getAnimationDebug();
      expect(debug.gltf.loaded).toBe(false);
      expect(debug.gltf.active).toBe(false);
      expect(debug.gltf.failed).toBe(true);
      expect(debug.gltf.error).toContain('network 404');
      expect(layer.modelErrors.some((m) => m.includes('gltf load failed'))).toBe(true);
      expect(layer.mesh.geometry).toBe(layer.geometry);
      expect(layer.mesh.geometry.getAttribute('position')?.count).toBeGreaterThan(0);
      expect(debug.hands.visible).toBe(true);
      // Procedural animation still works after fallback.
      layer.notifyFire();
      expect(layer.getAnimationDebug().muzzleVisible).toBe(true);
    } finally {
      layer.dispose();
    }
  });

  it('does not load the GLB when disabled (kill switch / tests)', async () => {
    let calls = 0;
    const layer = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      gltfSource: async () => {
        calls += 1;
        return buildSyntheticRifleSource();
      },
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(false);
      expect(calls).toBe(0);
      const debug = layer.getAnimationDebug();
      expect(debug.gltf.enabled).toBe(false);
      expect(debug.gltf.loaded).toBe(false);
      expect(debug.hands.visible).toBe(true);
    } finally {
      layer.dispose();
    }
  });
});
