import * as THREE from 'three';
import syntheticWeaponRaw from '../../../shared/models/examples/synthetic_weapon.json';
import type { BakedBundle, ModelDocument } from '../models/types';
import { createModelCatalog } from '../models/catalog';
import { validateModelDocument } from '../models/validate';
import { bakeModel } from '../models/vat-baker';
import {
  FIRST_PERSON_EYE_HEIGHT,
  FIRST_PERSON_HORIZONTAL_FOV_DEG,
  FIRST_PERSON_PITCH_LIMIT,
  WeaponLayer,
  applyFirstPersonPose,
  computeFirstPersonCameraPose,
  horizontalFovForVertical,
  isWeaponLayerIsolated,
  verticalFovForHorizontal,
} from './first-person';
import {
  WeaponAnimator,
  createDefaultWeaponAnimationConfig,
} from './weapon-animation';

describe('first-person camera', () => {
  it('follows local player feet position with eye height and clamps pitch to ±89°', () => {
    const pose = computeFirstPersonCameraPose({
      pos: { x: 3, y: 2, z: -4 },
      yaw: 0,
      pitch: 10,
    });
    expect(pose.position).toEqual([3, 2 + FIRST_PERSON_EYE_HEIGHT, -4]);
    expect(pose.pitch).toBeCloseTo(FIRST_PERSON_PITCH_LIMIT, 6);
    const down = computeFirstPersonCameraPose({
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: -10,
    });
    expect(down.pitch).toBeCloseTo(-FIRST_PERSON_PITCH_LIMIT, 6);
  });

  it('applies optional flight roll while preserving yaw/pitch', () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    const pose = applyFirstPersonPose(camera, {
      pos: { x: 1, y: 12, z: -3 },
      yaw: 0.5,
      pitch: 0.1,
      roll: 0.25,
      eyeHeight: 0.95,
    });
    expect(pose.position[1]).toBeCloseTo(12.95);
    expect(camera.rotation.y).toBeCloseTo(0.5);
    expect(camera.rotation.z).toBeCloseTo(0.25);
  });

  it('applies protocol yaw convention (yaw=0 faces -Z, +yaw toward -X)', () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    applyFirstPersonPose(camera, { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0 });
    const dir0 = new THREE.Vector3();
    camera.getWorldDirection(dir0);
    expect(dir0.x).toBeCloseTo(0, 5);
    expect(dir0.y).toBeCloseTo(0, 5);
    expect(dir0.z).toBeCloseTo(-1, 5);

    applyFirstPersonPose(camera, { pos: { x: 0, y: 0, z: 0 }, yaw: Math.PI / 2, pitch: 0 });
    const dir90 = new THREE.Vector3();
    camera.getWorldDirection(dir90);
    expect(dir90.x).toBeCloseTo(-1, 5);
    expect(dir90.z).toBeCloseTo(0, 5);

    applyFirstPersonPose(camera, { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: Math.PI / 2 });
    const dirUp = new THREE.Vector3();
    camera.getWorldDirection(dirUp);
    expect(dirUp.y).toBeGreaterThan(0.99);
  });
});

describe('first-person weapon layer isolation', () => {
  it('renders in a separate scene/camera with near clip and clearDepth so it cannot clip into walls', () => {
    const worldScene = new THREE.Scene();
    const layer = new WeaponLayer({ fov: 60, aspect: 16 / 9 });
    try {
      expect(layer.scene).not.toBe(worldScene);
      expect(worldScene.children).toHaveLength(0);
      expect(layer.clearDepthBeforeRender).toBe(true);
      expect(layer.camera.near).toBe(0.01);
      expect(layer.camera.far).toBeLessThanOrEqual(10);
      expect(isWeaponLayerIsolated(layer, worldScene)).toBe(true);

      const calls: string[] = [];
      const fakeRenderer = {
        autoClear: true,
        clearDepth: () => calls.push('clearDepth'),
        render: (scene: THREE.Scene, camera: THREE.Camera) => {
          expect(scene).toBe(layer.scene);
          expect(camera).toBe(layer.camera);
          calls.push('render');
        },
      };
      const result = layer.render(fakeRenderer as unknown as THREE.WebGLRenderer, 60);
      expect(calls).toEqual(['clearDepth', 'render']);
      expect(result.clearDepth).toBe(true);
      expect(result.near).toBe(0.01);
      expect(fakeRenderer.autoClear).toBe(true);

      // weapon mesh is never added to the world scene
      worldScene.add(layer.mesh);
      expect(isWeaponLayerIsolated(layer, worldScene)).toBe(false);
    } finally {
      layer.dispose();
    }
  });

  it('animates aiming down sights (FOV/pose transition) and supports immediate snap', () => {
    const layer = new WeaponLayer({ fov: 60 });
    try {
      const hip = layer.mesh.position.clone();
      expect(layer.camera.fov).toBe(60);
      layer.setAiming(true);
      // Immediate setter only updates the target; transition curve runs in update().
      expect(layer.aimingDownSights).toBe(true);
      expect(layer.camera.fov).toBe(60);
      const mid = layer.update(0.09);
      expect(mid.adsBlend).toBeGreaterThan(0);
      expect(mid.adsBlend).toBeLessThan(1);
      expect(layer.camera.fov).toBeLessThan(60);
      expect(layer.mesh.position.equals(hip)).toBe(false);
      let end = mid;
      for (let i = 0; i < 5; i += 1) end = layer.update(0.05);
      expect(end.adsBlend).toBe(1);
      expect(layer.camera.fov).toBeCloseTo(42, 5);
      expect(layer.update(0.1).fovScale).toBeCloseTo(0.7, 5);
      layer.setAiming(false);
      for (let i = 0; i < 5; i += 1) layer.update(0.05);
      expect(layer.camera.fov).toBe(60);
      expect(layer.mesh.position.distanceTo(hip)).toBeLessThan(1e-5);
      layer.setBaseFov(70);
      layer.setAspect(4 / 3);
      expect(layer.camera.fov).toBe(70);
      expect(layer.camera.aspect).toBeCloseTo(4 / 3);
      // Weapon stays within the dedicated layer's near/far range while aiming.
      layer.setAiming(true, { immediate: true });
      expect(layer.camera.fov).toBeCloseTo(49, 5);
      expect(-layer.mesh.position.z).toBeGreaterThan(layer.camera.near);
      expect(-layer.mesh.position.z).toBeLessThan(layer.camera.far);
    } finally {
      layer.dispose();
    }
  });

  it('uses a 90° horizontal FOV baseline and keeps ADS clear of the screen centre', () => {
    expect(horizontalFovForVertical(verticalFovForHorizontal(FIRST_PERSON_HORIZONTAL_FOV_DEG, 16 / 9), 16 / 9)).toBeCloseTo(90, 5);
    const layer = new WeaponLayer({ aspect: 16 / 9 });
    try {
      expect(layer.camera.fov).toBeCloseTo(verticalFovForHorizontal(90, 16 / 9), 5);
      expect(horizontalFovForVertical(layer.camera.fov, 16 / 9)).toBeCloseTo(90, 4);
      layer.setAiming(true, { immediate: true });
      layer.update(0.2);
      const adsHorizontal = horizontalFovForVertical(layer.camera.fov, 16 / 9);
      expect(adsHorizontal).toBeLessThan(90);
      expect(adsHorizontal).toBeGreaterThan(40);

      layer.mesh.updateMatrixWorld(true);
      layer.camera.updateMatrixWorld(true);
      layer.camera.updateProjectionMatrix();
      const pos = layer.geometry.getAttribute('position');
      let maxNdcY = -Infinity;
      let minNdcY = Infinity;
      let minNdcX = Infinity;
      let maxNdcX = -Infinity;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i += 1) {
        v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(layer.mesh.matrixWorld);
        v.project(layer.camera);
        maxNdcY = Math.max(maxNdcY, v.y);
        minNdcY = Math.min(minNdcY, v.y);
        minNdcX = Math.min(minNdcX, v.x);
        maxNdcX = Math.max(maxNdcX, v.x);
      }
      // Entire weapon sits below the view centre in ADS (no big block covering centre).
      expect(maxNdcY).toBeLessThan(-0.02);
      expect(Number.isFinite(minNdcY)).toBe(true);
      expect(minNdcX).toBeGreaterThan(-1.5);
      expect(maxNdcX).toBeLessThan(1.5);

      // Hip pose keeps the weapon on the right/lower side of the view.
      layer.setAiming(false, { immediate: true });
      layer.update(0.1);
      layer.mesh.updateMatrixWorld(true);
      let hipMinX = Infinity;
      let hipMaxY = -Infinity;
      for (let i = 0; i < pos.count; i += 1) {
        v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(layer.mesh.matrixWorld);
        v.project(layer.camera);
        hipMinX = Math.min(hipMinX, v.x);
        hipMaxY = Math.max(hipMaxY, v.y);
      }
      expect(hipMaxY).toBeLessThan(0.6);
      expect(hipMinX).toBeGreaterThan(-0.1);
    } finally {
      layer.dispose();
    }
  });

  it('loads the first-person weapon model from baked JSON model data', () => {
    const layer = new WeaponLayer({ fov: 60 });
    try {
      expect(layer.usingFallback).toBe(false);
      expect(layer.modelName).toBe('synthetic_weapon');
      expect(layer.geometry.getAttribute('position').count).toBe(8);
      expect(layer.geometry.getIndex()?.count).toBe(18);
      expect(layer.mesh.material).toBe(layer.material);
      expect(layer.material.color.r).toBeCloseTo(0.2, 5);
      expect(layer.material.color.g).toBeCloseTo(0.22, 5);
      expect(layer.material.color.b).toBeCloseTo(0.25, 5);
      expect(layer.getModelInfo()).toEqual({
        name: 'synthetic_weapon',
        fallback: false,
        vertexCount: 8,
        triangleCount: 6,
      });
    } finally {
      layer.dispose();
    }
  });

  it('renders a replaced weapon fixture model and falls back when missing', () => {
    const replacement = JSON.parse(JSON.stringify(syntheticWeaponRaw)) as ModelDocument;
    replacement.meshes[0].positions = replacement.meshes[0].positions.map((p) => [
      p[0] + 0.5,
      p[1],
      p[2],
    ]);
    replacement.materials[0].baseColorFactor = [0.7, 0.3, 0.1, 1];
    const baked = bakeModel(validateModelDocument(replacement), {
      source: {
        registryKey: 'weapon',
        manifest: 'examples/replaced_weapon.manifest.json',
        model: 'examples/replaced_weapon.json',
        modelSha256: 'b'.repeat(64),
      },
    });
    const bundle: BakedBundle = {
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: { weapon: baked },
    };
    const dataDriven = new WeaponLayer({ catalog: createModelCatalog(bundle) });
    try {
      expect(dataDriven.usingFallback).toBe(false);
      expect(dataDriven.geometry.getAttribute('position').getX(0)).toBeCloseTo(-0.06 + 0.5, 5);
      expect(dataDriven.material.color.r).toBeCloseTo(0.7, 5);
    } finally {
      dataDriven.dispose();
    }

    const fallback = new WeaponLayer({
      catalog: createModelCatalog({ schemaVersion: 'bad', models: {} }),
    });
    const worldScene = new THREE.Scene();
    try {
      expect(fallback.usingFallback).toBe(true);
      expect(fallback.geometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(fallback.material.depthTest).toBe(true);
      expect(fallback.modelErrors.some((message) => message.includes('weapon'))).toBe(true);
      expect(isWeaponLayerIsolated(fallback, worldScene)).toBe(true);
      const calls: string[] = [];
      const fakeRenderer = {
        autoClear: true,
        clearDepth: () => calls.push('clearDepth'),
        render: () => calls.push('render'),
      };
      const result = fallback.render(fakeRenderer as unknown as THREE.WebGLRenderer, 60);
      expect(calls).toEqual(['clearDepth', 'render']);
      expect(result.clearDepth).toBe(true);
    } finally {
      fallback.dispose();
    }
  });

  it('switches first-person weapon model by weapon id (weapon:<id>) and falls back on missing', () => {
    const layer = new WeaponLayer({ fov: 60, weaponId: 'm4a1' });
    try {
      expect(layer.usingFallback).toBe(false);
      expect(layer.modelName).toBe('m4a1');
      expect(layer.modelErrors).toEqual([]);
      const m4a1Attr = layer.geometry.getAttribute('position');

      const info = layer.setWeaponId('ak74');
      expect(info.name).toBe('ak74');
      expect(info.fallback).toBe(false);
      expect(layer.modelName).toBe('ak74');
      const akAttr = layer.geometry.getAttribute('position');
      expect(akAttr.count).toBeGreaterThan(0);
      // Distinct JSON model geometry (deterministic per-weapon params/detail).
      let differs = akAttr.count !== m4a1Attr.count;
      if (!differs) {
        for (let i = 0; i < akAttr.count; i += 1) {
          if (
            Math.abs(akAttr.getX(i) - m4a1Attr.getX(i)) > 1e-4 ||
            Math.abs(akAttr.getY(i) - m4a1Attr.getY(i)) > 1e-4 ||
            Math.abs(akAttr.getZ(i) - m4a1Attr.getZ(i)) > 1e-4
          ) {
            differs = true;
            break;
          }
        }
      }
      expect(differs).toBe(true);
      expect(layer.geometry.getAttribute('color')).toBeDefined();
      expect(layer.material.vertexColors).toBe(true);
      expect(layer.getAnimationDebug().hands.visible).toBe(true);
      expect(layer.getAnimationDebug().hands.triangles).toBeGreaterThan(24);

      // Pistol / sniper heights and lengths differ from the M4A1 geometry.
      layer.setWeaponId('desert_eagle');
      expect(layer.modelName).toBe('desert_eagle');
      const pistolBox = new THREE.Box3().setFromBufferAttribute(
        layer.geometry.getAttribute('position') as THREE.BufferAttribute,
      );
      layer.setWeaponId('m200');
      expect(layer.modelName).toBe('m200');
      const sniperBox = new THREE.Box3().setFromBufferAttribute(
        layer.geometry.getAttribute('position') as THREE.BufferAttribute,
      );
      const pistolLen = pistolBox.max.z - pistolBox.min.z;
      const sniperLen = sniperBox.max.z - sniperBox.min.z;
      expect(sniperLen).toBeGreaterThan(pistolLen * 2);
    } finally {
      layer.dispose();
    }

    // Missing weapon model in a corrupt/empty catalog falls back to placeholder.
    const fallback = new WeaponLayer({
      fov: 60,
      weaponId: 'm4a1',
      catalog: createModelCatalog({ schemaVersion: 'bad', models: {} }),
    });
    try {
      expect(fallback.usingFallback).toBe(true);
      expect(fallback.modelName).toBe('procedural_weapon');
      expect(fallback.geometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(fallback.modelErrors.length).toBeGreaterThan(0);
    } finally {
      fallback.dispose();
    }
  });
});

describe('first-person weapon procedural animation baseline', () => {
  it('provides configurable bob, sway, recoil, ADS, reload and switch curves', () => {
    const animator = new WeaponAnimator();
    // ADS transition curve.
    animator.setAiming(true);
    const half = animator.update({ dt: 0.09 });
    expect(half.adsBlend).toBeGreaterThan(0.2);
    expect(half.adsBlend).toBeLessThan(0.8);
    const full = animator.update({ dt: 0.5 });
    expect(full.adsBlend).toBe(1);
    expect(full.fovScale).toBeCloseTo(0.7, 5);
    animator.setAiming(false);
    for (let i = 0; i < 5; i += 1) animator.update({ dt: 0.05 });
    expect(animator.getPose().adsBlend).toBe(0);

    // Movement bob is speed-driven and decays to zero when still.
    let bobPose = animator.update({ dt: 1 / 60, speed: 5, sprinting: false });
    let maxBobOffset = 0;
    for (let i = 0; i < 40; i += 1) {
      bobPose = animator.update({ dt: 1 / 60, speed: 5 });
      maxBobOffset = Math.max(
        maxBobOffset,
        Math.abs(bobPose.position.x) + Math.abs(bobPose.position.y),
      );
    }
    expect(bobPose.bobAmount).toBeGreaterThan(0.5);
    expect(maxBobOffset).toBeGreaterThan(0.002);
    for (let i = 0; i < 120; i += 1) bobPose = animator.update({ dt: 1 / 60, speed: 0 });
    expect(bobPose.bobAmount).toBeLessThan(0.02);

    // Sway reacts to mouse delta (frame-rate independent input, no *dt on deltas).
    const yawSway = animator.update({ dt: 1 / 60, lookDeltaYaw: 0.2 });
    expect(Math.abs(yawSway.sway.yaw)).toBeGreaterThan(0.005);
    const pitchSway = animator.update({ dt: 1 / 60, lookDeltaPitch: -0.2 });
    expect(Math.abs(pitchSway.sway.pitch)).toBeGreaterThan(0.005);
    let settle = pitchSway;
    for (let i = 0; i < 120; i += 1) settle = animator.update({ dt: 1 / 60 });
    expect(Math.abs(settle.sway.pitch)).toBeLessThan(0.002);
    expect(Math.abs(settle.sway.yaw)).toBeLessThan(0.002);

    // Recoil kick on fire then exponential recovery.
    animator.triggerFire();
    const kick = animator.getPose();
    expect(kick.recoil.back).toBeGreaterThan(0.005);
    expect(kick.recoil.pitch).toBeGreaterThan(0.01);
    expect(kick.position.z).toBeGreaterThan(0.005);
    expect(kick.muzzleFlash).toBeGreaterThan(0);
    let recovered = kick;
    for (let i = 0; i < 120; i += 1) recovered = animator.update({ dt: 1 / 60 });
    expect(recovered.recoil.back).toBeLessThan(0.0005);
    expect(recovered.muzzleFlash).toBe(0);

    // Reload curve follows server reloading flag and duration, returns on finish.
    const reloadStart = animator.update({ dt: 0.01, reloading: true, reloadDuration: 2 });
    expect(reloadStart.reloadProgress).toBeGreaterThan(0);
    let reloadMid = reloadStart;
    for (let i = 0; i < 60; i += 1) {
      reloadMid = animator.update({ dt: 0.016, reloading: true, reloadDuration: 2 });
    }
    expect(reloadMid.reloadProgress).toBeGreaterThan(0.35);
    expect(reloadMid.reloadProgress).toBeLessThan(0.65);
    expect(reloadMid.position.y).toBeLessThan(-0.03);
    expect(Math.abs(reloadMid.rotation.z)).toBeGreaterThan(0.01);
    let reloadEnd = reloadMid;
    for (let i = 0; i < 80; i += 1) {
      reloadEnd = animator.update({ dt: 0.016, reloading: false });
    }
    expect(reloadEnd.reloadProgress).toBe(0);
    expect(Math.abs(reloadEnd.position.y)).toBeLessThan(0.002);

    // Switch lower/raise curve triggered by weapon change or server switching.
    animator.notifyWeaponChanged(0.3);
    let sw = animator.update({ dt: 0.05 });
    expect(sw.switchBlend).toBeGreaterThan(0.1);
    expect(sw.position.y).toBeLessThan(-0.01);
    for (let i = 0; i < 30; i += 1) sw = animator.update({ dt: 0.05 });
    expect(sw.switchBlend).toBe(0);
    expect(sw.switchProgress).toBe(1);
  });

  it('supports disabling animation and reduced-motion damping', () => {
    const config = createDefaultWeaponAnimationConfig();
    expect(config.ads.fovScale).toBeCloseTo(0.7, 5);
    const animator = new WeaponAnimator();
    animator.setAiming(true, true);
    animator.triggerFire();
    const normal = animator.update({ dt: 0.016, speed: 5, lookDeltaYaw: 0.2 });
    animator.setConfig({ reducedMotion: true });
    const reduced = animator.update({ dt: 0.3, speed: 5, lookDeltaYaw: 0.2 });
    expect(reduced.effectiveScale).toBeCloseTo(config.reducedMotionScale, 5);
    expect(Math.abs(reduced.position.x)).toBeLessThan(Math.abs(normal.position.x) + 0.01);
    expect(Math.abs(reduced.recoil.back)).toBeLessThan(Math.abs(normal.recoil.back));

    animator.setConfig({ enabled: false });
    animator.triggerFire();
    const off = animator.update({ dt: 0.1, speed: 5, lookDeltaYaw: 0.4, reloading: true });
    expect(off.effectiveScale).toBe(0);
    expect(off.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(off.rotation).toEqual({ x: 0, y: 0, z: 0 });
    expect(off.recoil.back).toBe(0);
    animator.setAiming(false, true);
    expect(animator.getPose().adsBlend).toBe(0);
  });

  it('wires fire kick, muzzle flash, reload debug curve and hands through WeaponLayer', () => {
    const layer = new WeaponLayer({ weaponId: 'm4a1' });
    try {
      const baseDebug = layer.getAnimationDebug();
      expect(baseDebug.hands.visible).toBe(true);
      expect(baseDebug.hands.gloves).toBeGreaterThan(0);
      expect(baseDebug.hands.sleeves).toBeGreaterThan(0);
      expect(baseDebug.hands.pistol).toBe(false);
      expect(baseDebug.muzzleVisible).toBe(false);
      expect(baseDebug.horizontalFov).toBeCloseTo(90, 3);

      layer.notifyFire();
      expect(layer.getAnimationDebug().muzzleVisible).toBe(true);
      const kicked = layer.mesh.position.z;
      for (let i = 0; i < 60; i += 1) layer.update(1 / 60);
      expect(layer.getAnimationDebug().muzzleVisible).toBe(false);
      expect(layer.mesh.position.z).toBeLessThan(kicked);

      const beforeReload = layer.mesh.position.y;
      layer.debugTriggerReload(1.0);
      for (let i = 0; i < 5; i += 1) layer.update(0.1);
      expect(layer.getAnimationDebug().reloadProgress).toBeCloseTo(0.5, 1);
      expect(layer.mesh.position.y).toBeLessThan(beforeReload - 0.05);
      for (let i = 0; i < 6; i += 1) layer.update(0.1);
      expect(layer.getAnimationDebug().reloadProgress).toBe(0);

      const beforeSwitch = layer.mesh.position.y;
      layer.notifyWeaponChanged(0.3);
      layer.update(0.1);
      layer.update(0.05);
      expect(layer.getAnimationDebug().switchBlend).toBeGreaterThan(0.8);
      expect(layer.mesh.position.y).toBeLessThan(beforeSwitch - 0.05);

      layer.setReducedMotion(true);
      expect(layer.getAnimationDebug().effectiveScale).toBeCloseTo(0.25, 5);
      layer.setAnimationConfig({ enabled: false });
      expect(layer.getAnimationDebug().effectiveScale).toBe(0);
    } finally {
      layer.dispose();
    }
  });
});
