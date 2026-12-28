import * as THREE from 'three';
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
    } finally {
      layer.dispose();
    }
  });
});
