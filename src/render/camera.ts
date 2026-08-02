/**
 * FPS 相机（技术方案 §4）。
 * PointerLock 绑定鼠标视角，每帧从快照同步玩家位置。
 */

import { PerspectiveCamera } from 'three';

const SENSITIVITY = 0.002;
const MAX_PITCH = Math.PI / 2 - 0.01;

export class FPSCamera {
  readonly camera: PerspectiveCamera;
  private enabled = false;

  constructor() {
    this.camera = new PerspectiveCamera(
      80, // FOV（BattleBit 风格宽视野；T4 ADS 时缩窄）
      window.innerWidth / window.innerHeight,
      0.1,
      500,
    );
    this.camera.position.set(0, 1.7, 0);
  }

  enable(domElement: HTMLElement): void {
    domElement.addEventListener('click', () => {
      domElement.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.enabled = document.pointerLockElement === domElement;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      const { camera } = this;
      const yaw = -e.movementX * SENSITIVITY;
      const pitch = -e.movementY * SENSITIVITY;

      camera.rotation.order = 'YXZ';
      camera.rotation.y += yaw;
      camera.rotation.x = Math.max(
        -MAX_PITCH,
        Math.min(MAX_PITCH, camera.rotation.x + pitch),
      );
    });
  }

  /** 设置 FOV（T4 ADS 用） */
  setFov(fov: number): void {
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  /** 从快照同步位置 */
  syncPosition(x: number, y: number, z: number): void {
    this.camera.position.set(x, y, z);
  }

  get domElement(): HTMLElement {
    return document.body;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  resize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }
}
