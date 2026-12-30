import * as THREE from 'three';
import { WeaponLayer } from './first-person';
import { createHiDetailRifleRig } from './first-person-rifle-v2';

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh);
  });
  return meshes;
}

describe('V2 high-detail procedural M4 + tactical gloves rig', () => {
  it('builds a multi-part PBR rifle/hands rig in the 4k-10k triangle range', () => {
    const rig = createHiDetailRifleRig();
    try {
      expect(rig.triangleCount).toBeGreaterThanOrEqual(4000);
      expect(rig.triangleCount).toBeLessThanOrEqual(10000);
      expect(rig.meshCount).toBeLessThanOrEqual(40);
      expect(rig.materials).toEqual(
        expect.arrayContaining([
          'first-person:v2-metal',
          'first-person:v2-polymer',
          'first-person:v2-glove',
          'first-person:v2-sleeve',
          'first-person:v2-red-dot',
        ]),
      );
      const meshes = collectMeshes(rig.root);
      expect(meshes.length).toBe(rig.meshCount);
      for (const mesh of meshes) {
        expect(mesh.frustumCulled).toBe(false);
        const material = mesh.material as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
        expect(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial).toBe(true);
      }
      const metal = meshes
        .map((m) => m.material as THREE.MeshStandardMaterial)
        .find((m) => m.name === 'first-person:v2-metal');
      expect(metal?.metalness).toBeGreaterThan(0.6);
      const glove = meshes
        .map((m) => m.material as THREE.MeshStandardMaterial)
        .find((m) => m.name === 'first-person:v2-glove');
      expect(glove?.roughness).toBeGreaterThan(0.7);
      // Articulated parts exist for reload/fire feedback.
      expect(rig.root.getObjectByName('first-person:v2-magazine')).toBeDefined();
      expect(rig.root.getObjectByName('first-person:v2-charging')).toBeDefined();
      expect(rig.root.getObjectByName('first-person:v2-bolt')).toBeDefined();
      expect(rig.root.getObjectByName('first-person:v2-leftHand')).toBeDefined();
    } finally {
      rig.dispose();
    }
  });

  it('animates magazine / charging handle during reload and bolt on fire', () => {
    const rig = createHiDetailRifleRig();
    try {
      const magazine = rig.root.getObjectByName('first-person:v2-magazine')!;
      const charging = rig.root.getObjectByName('first-person:v2-charging')!;
      const bolt = rig.root.getObjectByName('first-person:v2-bolt')!;
      const rightHand = rig.root.getObjectByName('first-person:v2-rightHand')!;
      const base = {
        adsBlend: 0,
        reloadProgress: 0,
        reloadBlend: 0,
        switchBlend: 0,
        sprintBlend: 0,
      };
      rig.setPose({ ...base, reloadProgress: 0.4, reloadBlend: 1 });
      expect(magazine.position.y).toBeLessThan(-0.05);
      expect(rightHand.position.y).toBe(0);
      rig.setPose({ ...base, reloadProgress: 0.9, reloadBlend: 1 });
      expect(magazine.position.y).toBeCloseTo(0, 5);
      expect(charging.position.z).toBeGreaterThan(0.02);
      rig.setPose(base);
      expect(magazine.position.y).toBeCloseTo(0, 5);
      expect(charging.position.z).toBeCloseTo(0, 5);

      rig.notifyFire();
      expect(bolt.position.z).toBeGreaterThan(0.02);
      for (let i = 0; i < 40; i += 1) rig.update(1 / 60);
      expect(bolt.position.z).toBeLessThan(0.005);
    } finally {
      rig.dispose();
    }
  });
});

describe('WeaponLayer V2 asset integration', () => {
  it('mounts V2 by default when GLB loading is enabled and aligns the red dot in ADS', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      aspect: 16 / 9,
      weaponId: 'm4a1',
      enableGltf: true,
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      const debug = layer.getAnimationDebug();
      expect(debug.gltf).toMatchObject({
        enabled: true,
        loaded: true,
        active: true,
        failed: false,
        assetKind: 'v2',
      });
      expect(debug.gltf.triangleCount).toBeGreaterThanOrEqual(4000);
      expect(debug.gltf.triangleCount).toBeLessThanOrEqual(10000);
      expect(layer.mesh.geometry.getAttribute('position')).toBeUndefined();

      const rigRoot = layer.mesh.getObjectByName('first-person:v2-rifle')!;
      expect(rigRoot).toBeDefined();

      // Finish the initial raise curve before checking ADS framing.
      for (let i = 0; i < 20; i += 1) layer.update(0.05);
      // ADS: optic centre (red dot) projects to the screen centre.
      layer.setAiming(true, { immediate: true });
      layer.update(0.2);
      layer.mesh.updateMatrixWorld(true);
      layer.camera.updateMatrixWorld(true);
      layer.camera.updateProjectionMatrix();
      const dot = new THREE.Vector3(0, 0.108, -0.074).applyMatrix4(layer.mesh.matrixWorld);
      const ndc = dot.clone().project(layer.camera);
      expect(Math.abs(ndc.x)).toBeLessThan(0.02);
      expect(Math.abs(ndc.y)).toBeLessThan(0.02);

      // ADS framing: weapon/hands stay reasonable on screen (no giant close-up).
      const meshes = collectMeshes(rigRoot);
      const v = new THREE.Vector3();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const mesh of meshes) {
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i += 1) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
          if (v.z > -0.05) continue;
          v.project(layer.camera);
          minX = Math.min(minX, v.x);
          maxX = Math.max(maxX, v.x);
          minY = Math.min(minY, v.y);
          maxY = Math.max(maxY, v.y);
        }
      }
      expect(maxX - minX).toBeLessThan(8);
      expect(minY).toBeLessThan(-0.1);

      // Hip: weapon occupies the lower-right quadrant, not the screen centre.
      layer.setAiming(false, { immediate: true });
      layer.update(0.1);
      layer.mesh.updateMatrixWorld(true);
      const hipCenter = new THREE.Vector3(0.02, 0.0, -0.22)
        .applyMatrix4(layer.mesh.matrixWorld)
        .project(layer.camera);
      expect(hipCenter.x).toBeGreaterThan(0.05);
      expect(hipCenter.y).toBeLessThan(0.1);
    } finally {
      layer.dispose();
    }
  });

  it('drives V2 reload/fire through notifyFire and server reload state', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      aspect: 16 / 9,
      weaponId: 'm4a1',
      enableGltf: true,
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      const rigRoot = layer.mesh.getObjectByName('first-person:v2-rifle')!;
      const magazine = rigRoot.getObjectByName('first-person:v2-magazine')!;
      layer.notifyFire();
      expect(layer.getAnimationDebug().muzzleVisible).toBe(true);
      const shells = layer.scene.children.filter((c) => c.name.startsWith('first-person:shell-'));
      expect(shells.some((c) => c.visible)).toBe(true);
      for (let i = 0; i < 30; i += 1) layer.update(1 / 60, { reloading: true, reloadDuration: 1.2 });
      expect(layer.getAnimationDebug().reloadProgress).toBeGreaterThan(0.4);
      expect(magazine.position.y).toBeLessThan(-0.05);
      for (let i = 0; i < 60; i += 1) layer.update(1 / 60, { reloading: false });
      expect(magazine.position.y).toBeCloseTo(0, 4);
    } finally {
      layer.dispose();
    }
  });

  it('keeps the legacy GLB mode available via rifleAssetMode', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      enableGltf: true,
      rifleAssetMode: 'glb',
      gltfSource: async () => {
        const scene = new THREE.Group();
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.1, 0.6),
          new THREE.MeshStandardMaterial({ name: 'GunMaterial' }),
        );
        scene.add(mesh);
        return { scene };
      },
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      expect(layer.getAnimationDebug().gltf.assetKind).toBe('glb');
    } finally {
      layer.dispose();
    }
  });
});
