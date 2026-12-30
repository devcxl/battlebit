import * as THREE from 'three';
import { WeaponLayer } from './first-person';
import { createHiDetailRifleRig } from './first-person-rifle-v3';

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh);
  });
  return meshes;
}

describe('V3 first-person carbine rebuild (#226)', () => {
  it('keeps the rig in budget with layered PBR materials and compact optic parts', () => {
    const rig = createHiDetailRifleRig();
    try {
      expect(rig.triangleCount).toBeGreaterThanOrEqual(8000);
      expect(rig.triangleCount).toBeLessThanOrEqual(10000);
      expect(rig.meshCount).toBeLessThanOrEqual(40);
      expect(rig.materials).toEqual(
        expect.arrayContaining([
          'first-person:v2-metal',
          'first-person:v2-polymer',
          'first-person:v2-fde',
          'first-person:v2-leather',
          'first-person:v2-glove',
          'first-person:v2-sleeve',
          'first-person:v2-red-dot',
        ]),
      );
      const meshes = collectMeshes(rig.root);
      const fde = meshes
        .map((m) => m.material as THREE.MeshStandardMaterial)
        .find((m) => m.name === 'first-person:v2-fde');
      expect(fde?.roughness).toBeGreaterThan(0.5);
      expect(fde?.metalness).toBeLessThan(0.2);
      const metal = meshes
        .map((m) => m.material as THREE.MeshStandardMaterial)
        .find((m) => m.name === 'first-person:v2-metal');
      expect(metal?.metalness).toBeGreaterThan(0.8);
      expect(rig.layout.weaponFov).toBeGreaterThanOrEqual(48);
      expect(rig.layout.weaponFov).toBeLessThanOrEqual(62);
    } finally {
      rig.dispose();
    }
  });

  it('uses an independent view-model FOV and keeps the micro red dot centred in ADS', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      aspect: 16 / 9,
      weaponId: 'm4a1',
      enableGltf: true,
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      for (let i = 0; i < 20; i += 1) layer.update(0.05);
      const hip = layer.getAnimationDebug();
      expect(hip.weaponFov).toBe(54);
      expect(hip.fov).toBeCloseTo(54, 3);
      expect(hip.gltf.assetKind).toBe('v2');

      layer.setAiming(true, { immediate: true });
      layer.update(0.2);
      const ads = layer.getAnimationDebug();
      // Weapon FOV stays decoupled from the main ADS zoom (no giant gun).
      expect(ads.fov).toBeCloseTo(54, 3);
      expect(ads.adsBlend).toBeGreaterThan(0.98);
      layer.mesh.updateMatrixWorld(true);
      layer.camera.updateMatrixWorld(true);
      layer.camera.updateProjectionMatrix();
      const dot = new THREE.Vector3(0, 0.108, -0.074).applyMatrix4(layer.mesh.matrixWorld);
      const ndc = dot.clone().project(layer.camera);
      expect(Math.abs(ndc.x)).toBeLessThan(0.01);
      expect(Math.abs(ndc.y)).toBeLessThan(0.01);

      // Optic window/hood stays compact on screen (does not block the view).
      const rigRoot = layer.mesh.getObjectByName('first-person:v2-rifle')!;
      const meshes = collectMeshes(rigRoot);
      const v = new THREE.Vector3();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const mesh of meshes) {
        if (!mesh.name.includes(':root:metal')) continue;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i += 1) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
          if (v.z > -0.05) continue;
          if (Math.abs(v.x) > 0.1) continue;
          v.project(layer.camera);
          minX = Math.min(minX, v.x);
          maxX = Math.max(maxX, v.x);
          minY = Math.min(minY, v.y);
          maxY = Math.max(maxY, v.y);
        }
      }
      expect(maxX - minX).toBeLessThan(1.2);
      expect(maxY).toBeLessThan(0.45);
    } finally {
      layer.dispose();
    }
  });

  it('shows the support hand following the magazine during reload and drives charging handle', async () => {
    const layer = new WeaponLayer({ fov: 60, aspect: 16 / 9, weaponId: 'm4a1', enableGltf: true });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      const rigRoot = layer.mesh.getObjectByName('first-person:v2-rifle')!;
      const magazine = rigRoot.getObjectByName('first-person:v2-magazine')!;
      const leftHand = rigRoot.getObjectByName('first-person:v2-leftHand')!;
      const charging = rigRoot.getObjectByName('first-person:v2-charging')!;
      const baseLeft = leftHand.position.clone();
      layer.setAiming(false, { immediate: true });
      layer.update(0.1, { reloading: true, reloadDuration: 2.4 });
      for (let i = 0; i < 17; i += 1) layer.update(0.05, { reloading: true, reloadDuration: 2.4 });
      // ~35%: old mag dropped, support hand moved to the magwell.
      expect(magazine.position.y).toBeLessThan(-0.05);
      expect(leftHand.position.z).toBeGreaterThan(baseLeft.z + 0.08);
      expect(leftHand.position.y).toBeLessThan(baseLeft.y - 0.03);
      for (let i = 0; i < 26; i += 1) layer.update(0.05, { reloading: true, reloadDuration: 2.4 });
      // ~90%: new mag seated, charging handle racked.
      expect(magazine.position.y).toBeCloseTo(0, 2);
      expect(charging.position.z).toBeGreaterThan(0.02);
    } finally {
      layer.dispose();
    }
  });

  it('keeps reduced-motion / disabled animation stable for the V3 rig', async () => {
    const layer = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      enableGltf: true,
      reducedMotion: true,
    });
    try {
      expect(await layer.loadRifleAsset()).toBe(true);
      layer.setAiming(true, { immediate: true });
      layer.notifyFire();
      const reduced = layer.getAnimationDebug();
      expect(reduced.effectiveScale).toBeLessThan(1);
      layer.setAnimationConfig({ enabled: false });
      layer.update(0.1, { speed: 5, reloading: true });
      const off = layer.getAnimationDebug();
      expect(off.effectiveScale).toBe(0);
      expect(off.muzzleVisible).toBe(false);
      expect(layer.mesh.position.y).toBeCloseTo(off.adsPosition[1], 5);
      expect(layer.mesh.position.x).toBeCloseTo(off.adsPosition[0], 5);
    } finally {
      layer.dispose();
    }
  });
});
