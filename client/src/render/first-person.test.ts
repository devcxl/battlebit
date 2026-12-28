import * as THREE from 'three';
import syntheticWeaponRaw from '../../../shared/models/examples/synthetic_weapon.json';
import type { BakedBundle, ModelDocument } from '../models/types';
import { createModelCatalog } from '../models/catalog';
import { validateModelDocument } from '../models/validate';
import { bakeModel } from '../models/vat-baker';
import {
  FIRST_PERSON_EYE_HEIGHT,
  FIRST_PERSON_PITCH_LIMIT,
  WeaponLayer,
  applyFirstPersonPose,
  computeFirstPersonCameraPose,
  isWeaponLayerIsolated,
} from './first-person';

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

  it('supports aiming down sights (FOV and weapon pose change)', () => {
    const layer = new WeaponLayer({ fov: 60 });
    try {
      const hip = layer.mesh.position.clone();
      expect(layer.camera.fov).toBe(60);
      layer.setAiming(true);
      expect(layer.aimingDownSights).toBe(true);
      expect(layer.camera.fov).toBeLessThan(60);
      expect(layer.mesh.position.equals(hip)).toBe(false);
      layer.setAiming(false);
      expect(layer.camera.fov).toBe(60);
      expect(layer.mesh.position.equals(hip)).toBe(true);
      layer.setBaseFov(70);
      layer.setAspect(4 / 3);
      expect(layer.camera.fov).toBe(70);
      expect(layer.camera.aspect).toBeCloseTo(4 / 3);
      // Weapon stays within the dedicated layer's near/far range while aiming.
      layer.setAiming(true);
      expect(-layer.mesh.position.z).toBeGreaterThan(layer.camera.near);
      expect(-layer.mesh.position.z).toBeLessThan(layer.camera.far);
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
      const m4a1FirstZ = layer.geometry.getAttribute('position').getZ(0);

      const info = layer.setWeaponId('ak74');
      expect(info.name).toBe('ak74');
      expect(info.fallback).toBe(false);
      expect(layer.modelName).toBe('ak74');
      const akPositions = layer.geometry.getAttribute('position').count;
      expect(akPositions).toBeGreaterThan(0);
      // Distinct JSON model geometry (deterministic per-weapon scale/params).
      expect(layer.geometry.getAttribute('position').getZ(0)).not.toBeCloseTo(
        m4a1FirstZ,
        4,
      );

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
