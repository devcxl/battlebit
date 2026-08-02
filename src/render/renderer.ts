/**
 * Three.js 渲染器（技术方案 §4）。
 * 只读 GameCore 快照进行渲染，不持有游戏逻辑。
 */

import {
  Scene,
  WebGLRenderer,
  PCFSoftShadowMap,
  DirectionalLight,
  AmbientLight,
  Color,
  type PerspectiveCamera,
} from 'three';

export class GameRenderer {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;

  constructor() {
    this.renderer = new WebGLRenderer({ antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = PCFSoftShadowMap;

    this.scene.background = new Color(0x87ceeb); // 天蓝色
    this.scene.fog = null;

    // 单方向光（无阴影）+ 环境光
    const sun = new DirectionalLight(0xffffff, 1.2);
    sun.position.set(100, 200, 50);
    this.scene.add(sun);

    const ambient = new AmbientLight(0x404060, 0.6);
    this.scene.add(ambient);
  }

  mount(container: HTMLElement): void {
    container.appendChild(this.renderer.domElement);
  }

  render(camera: PerspectiveCamera): void {
    this.renderer.render(this.scene, camera);
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(): void {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  dispose(): void {
    this.renderer.dispose();
  }
}
