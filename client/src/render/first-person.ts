import * as THREE from 'three';
import { mergeBoxGeometries } from './material-batching';

export const FIRST_PERSON_EYE_HEIGHT = 1.62;
export const FIRST_PERSON_PITCH_LIMIT = (89 * Math.PI) / 180;

export interface LocalPlayerPose {
  pos: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  aiming?: boolean;
  sprinting?: boolean;
}

export interface FirstPersonCameraPose {
  position: [number, number, number];
  yaw: number;
  pitch: number;
}

/** 计算第一人称相机位姿：脚底位置 + 眼高，俯仰限制 ±89°。 */
export function computeFirstPersonCameraPose(
  state: LocalPlayerPose,
  eyeHeight: number = FIRST_PERSON_EYE_HEIGHT,
): FirstPersonCameraPose {
  const pitch = Math.max(
    -FIRST_PERSON_PITCH_LIMIT,
    Math.min(FIRST_PERSON_PITCH_LIMIT, state.pitch),
  );
  return {
    position: [state.pos.x, state.pos.y + eyeHeight, state.pos.z],
    yaw: state.yaw,
    pitch,
  };
}

export function applyFirstPersonPose(
  camera: THREE.PerspectiveCamera,
  state: LocalPlayerPose,
  eyeHeight: number = FIRST_PERSON_EYE_HEIGHT,
): FirstPersonCameraPose {
  const pose = computeFirstPersonCameraPose(state, eyeHeight);
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ');
  camera.updateMatrixWorld();
  return pose;
}

function buildWeaponGeometry(): THREE.BufferGeometry {
  // 程序化占位枪模：机匣 + 枪管 + 握把 + 弹匣（独立武器层内渲染）。
  return mergeBoxGeometries([
    { min: [-0.06, -0.04, -0.28], max: [0.06, 0.07, 0.12] },
    { min: [-0.028, -0.015, -0.62], max: [0.028, 0.025, -0.28] },
    { min: [-0.045, -0.19, 0.02], max: [0.045, -0.04, 0.1] },
    { min: [-0.04, -0.22, -0.12], max: [0.04, -0.04, -0.02] },
  ]);
}

export interface WeaponLayerOptions {
  fov?: number;
  aspect?: number;
}

/**
 * 第一人称武器独立层：独立场景 + 独立近裁剪相机（near=0.01），主场景渲染后
 * clearDepth 再渲染，避免武器被世界几何裁剪/遮挡，也不与静态世界合批。
 */
export class WeaponLayer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.MeshStandardMaterial;
  /** 渲染前清深度（独立层，防止武器穿墙/被近平面裁剪）。 */
  readonly clearDepthBeforeRender = true;
  private aiming = false;
  private baseFov: number;
  private readonly basePosition = new THREE.Vector3(0.24, -0.22, -0.48);
  private readonly adsPosition = new THREE.Vector3(0.0, -0.15, -0.36);

  constructor(options: WeaponLayerOptions = {}) {
    this.baseFov = options.fov ?? 60;
    this.camera = new THREE.PerspectiveCamera(this.baseFov, options.aspect ?? 16 / 9, 0.01, 10);
    this.geometry = buildWeaponGeometry();
    this.material = new THREE.MeshStandardMaterial({
      color: 0x2f343b,
      roughness: 0.55,
      metalness: 0.45,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'first-person:weapon';
    this.mesh.position.copy(this.basePosition);
    this.mesh.rotation.set(0.02, 0.08, 0.0);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(0.4, 0.8, 0.3);
    this.scene.add(key);
    const fill = new THREE.HemisphereLight(0xdfeeff, 0x40352b, 1.1);
    this.scene.add(fill);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setBaseFov(fov: number): void {
    this.baseFov = fov;
    this.camera.fov = this.aiming ? fov * 0.7 : fov;
    this.camera.updateProjectionMatrix();
  }

  setAiming(aiming: boolean): void {
    this.aiming = aiming;
    this.mesh.position.copy(aiming ? this.adsPosition : this.basePosition);
    this.camera.fov = aiming ? this.baseFov * 0.7 : this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  get aimingDownSights(): boolean {
    return this.aiming;
  }

  /**
   * 独立层渲染：仅清理深度缓冲后渲染武器场景，保留主场景颜色。
   * 返回本帧实际执行的渲染描述，便于调试与断言。
   */
  render(
    renderer: THREE.WebGLRenderer,
    baseFov: number,
  ): { clearDepth: boolean; scene: string; near: number; fov: number } {
    if (Math.abs(this.camera.fov - (this.aiming ? baseFov * 0.7 : baseFov)) > 1e-4) {
      this.camera.fov = this.aiming ? baseFov * 0.7 : baseFov;
      this.camera.updateProjectionMatrix();
    }
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
    return {
      clearDepth: this.clearDepthBeforeRender,
      scene: this.mesh.name,
      near: this.camera.near,
      fov: this.camera.fov,
    };
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.scene.removeFromParent();
  }
}

/**
 * 第一人称武器层不穿墙判定：武器层独立于世界场景且渲染前清理深度，
 * 因此不会与静态世界发生深度裁剪（返回 true 表示安全）。
 */
export function isWeaponLayerIsolated(
  weaponLayer: WeaponLayer,
  worldScene: THREE.Scene,
): boolean {
  return (
    weaponLayer.scene !== worldScene &&
    weaponLayer.clearDepthBeforeRender === true &&
    weaponLayer.camera.near > 0 &&
    weaponLayer.camera.near <= 0.05 &&
    !worldScene.children.includes(weaponLayer.mesh)
  );
}
