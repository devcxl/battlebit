/**
 * FPS 相机（技术方案 §4）。
 * 纯渲染相机：每帧从玩家状态（pos/yaw/pitch）同步位置与旋转。
 * 鼠标视角输入由 InputBridge 写回 player.yaw/pitch，本类不监听事件。
 */

import { PerspectiveCamera } from 'three';

export class FPSCamera {
  readonly camera: PerspectiveCamera;
  readonly domElement: HTMLElement = document.body;

  constructor() {
    this.camera = new PerspectiveCamera(
      80, // FOV（BattleBit 风格宽视野；T4 ADS 时缩窄）
      window.innerWidth / window.innerHeight,
      0.1,
      500,
    );
    this.camera.position.set(0, 1.7, 0);
    this.camera.rotation.order = 'YXZ';
  }

  /** 设置 FOV（ADS 用） */
  setFov(fov: number): void {
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  /** 从玩家状态同步位置与旋转（yaw 绕 Y 轴，pitch 绕 X 轴） */
  syncFromPlayer(pos: { x: number; y: number; z: number }, yaw: number, pitch: number): void {
    this.camera.position.set(pos.x, pos.y + 1.7, pos.z); // 眼睛高度
    this.camera.rotation.y = yaw;
    this.camera.rotation.x = pitch;
  }

  resize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }
}
