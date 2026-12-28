/**
 * Three.js 渲染器（技术方案 §4）。
 * 只读 GameCore 快照进行渲染，不持有游戏逻辑。
 */

import {
  ACESFilmicToneMapping,
  Scene,
  WebGLRenderer,
  PCFShadowMap,
  DirectionalLight,
  HemisphereLight,
  Color,
  Fog,
  Object3D,
  SRGBColorSpace,
  type PerspectiveCamera,
} from 'three';

export class GameRenderer {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  private readonly sun: DirectionalLight;
  private readonly sunTarget = new Object3D();
  private shadowFocusX = Number.NaN;
  private shadowFocusZ = Number.NaN;

  constructor() {
    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.domElement.classList.add('game-canvas');
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;

    const atmosphere = new Color(0x9aabb0);
    this.scene.background = atmosphere;
    this.scene.fog = new Fog(atmosphere, 75, 250);

    this.sun = new DirectionalLight(0xfff0cf, 2.2);
    this.sun.position.set(70, 120, 40);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -80;
    this.sun.shadow.camera.right = 80;
    this.sun.shadow.camera.top = 80;
    this.sun.shadow.camera.bottom = -80;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 260;
    this.sun.shadow.bias = -0.0002;
    this.sun.target = this.sunTarget;
    this.scene.add(this.sun, this.sunTarget);

    const skyLight = new HemisphereLight(0xb6c9db, 0x46503b, 1.1);
    this.scene.add(skyLight);
  }

  mount(container: HTMLElement): void {
    container.appendChild(this.renderer.domElement);
  }

  render(camera: PerspectiveCamera): void {
    this.renderer.render(this.scene, camera);
  }

  /** 阴影投射区域仅跟随玩家附近，避免 400m 地图阴影精度被稀释。 */
  updateLightingFocus(position: { x: number; z: number }): void {
    const x = Math.round(position.x / 10) * 10;
    const z = Math.round(position.z / 10) * 10;
    if (x === this.shadowFocusX && z === this.shadowFocusZ) return;
    this.shadowFocusX = x;
    this.shadowFocusZ = z;
    this.sun.position.set(x + 70, 120, z + 40);
    this.sunTarget.position.set(x, 0, z);
    this.sunTarget.updateMatrixWorld();
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(): void {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  dispose(): void {
    this.sun.shadow.dispose();
    this.scene.remove(this.sun, this.sunTarget);
    this.scene.clear();
    this.renderer.dispose();
  }
}
