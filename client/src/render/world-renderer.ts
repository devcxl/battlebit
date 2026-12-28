import * as THREE from 'three';
import { buildCameraPresets } from './camera-presets';
import { buildWorld, disposeBuiltWorld, type BuiltWorld } from './chunk-builder';
import {
  DEBUG_LAYER_IDS,
  DebugOverlay,
  debugOverlayStateWithRender,
  type DebugLayerFlags,
  type DebugLayerId,
  type DebugOverlayRenderInfo,
  type DebugOverlayViewState,
} from './debug-overlay';
import { computeFrameStats, type CameraPreset, type RenderStats } from './stats';
import type { RenderPackage } from './world-package';
import { CommandBus } from '../state/command-bus';
import { WorldStore } from '../state/world-store';

export interface WorldUiState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  stats: RenderStats | null;
  presetId: string;
  presets: CameraPreset[];
  mapId: string;
  debug: DebugOverlayViewState | null;
}

export function createInitialWorldUiState(): WorldUiState {
  return {
    status: 'loading',
    error: null,
    stats: null,
    presetId: '',
    presets: [],
    mapId: '',
    debug: null,
  };
}

export interface WorldRendererOptions {
  store?: WorldStore<WorldUiState>;
  commandBus?: CommandBus;
  initialPreset?: string;
  /** 是否默认开启调试叠加层（通常来自 ?debug=1）。 */
  debug?: boolean;
  /** 初始调试图层可见性（来自 ?layers=...）。 */
  debugLayers?: Partial<DebugLayerFlags>;
}

export interface WorldDebugApi {
  mapId: string;
  getStats(): RenderStats | null;
  setPreset(id: string): boolean;
  getPresets(): CameraPreset[];
  getCamera(): { position: [number, number, number]; target: [number, number, number] };
  getWorld(): BuiltWorld;
  getRendererInfo(): { calls: number; triangles: number; geometries: number };
  getDebug(): DebugOverlayViewState;
  setDebugEnabled(enabled: boolean): void;
  setDebugLayer(layer: DebugLayerId, visible: boolean): boolean;
  toggleDebugLayer(layer: DebugLayerId): boolean;
  getDebugRenderInfo(): DebugOverlayRenderInfo | null;
}

interface OrbitControllerOptions {
  maxDistance: number;
  moveSpeed: number;
  sprintSpeed: number;
}

/** 简单轨道相机：拖拽旋转、滚轮缩放、WASD 平移（Canvas 聚焦时）。 */
class OrbitCameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly dom: HTMLCanvasElement;
  private readonly target = new THREE.Vector3();
  private readonly spherical = new THREE.Spherical();
  private readonly keys = new Set<string>();
  private readonly options: OrbitControllerOptions;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  presetId = '';

  constructor(
    camera: THREE.PerspectiveCamera,
    dom: HTMLCanvasElement,
    options: OrbitControllerOptions,
  ) {
    this.camera = camera;
    this.dom = dom;
    this.options = options;
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('keydown', this.onKeyDown);
    dom.addEventListener('keyup', this.onKeyUp);
    dom.addEventListener('blur', this.onBlur);
  }

  getTarget(): THREE.Vector3 {
    return this.target;
  }

  applyPreset(preset: CameraPreset): void {
    this.presetId = preset.id;
    this.target.set(preset.target[0], preset.target[1], preset.target[2]);
    this.camera.position.set(preset.position[0], preset.position[1], preset.position[2]);
    if (preset.fov && preset.fov !== this.camera.fov) {
      this.camera.fov = preset.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  update(dt: number): void {
    if (this.keys.size === 0) return;
    let forward = 0;
    let right = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;
    if (forward === 0 && right === 0) return;

    const dir = new THREE.Vector3().subVectors(this.target, this.camera.position);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const speed =
      (this.keys.has('ShiftLeft') ? this.options.sprintSpeed : this.options.moveSpeed) * dt;
    const move = new THREE.Vector3()
      .addScaledVector(dir, forward * speed)
      .addScaledVector(side, right * speed);
    this.camera.position.add(move);
    this.target.add(move);
    this.camera.lookAt(this.target);
  }

  dispose(): void {
    this.dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.dom.removeEventListener('wheel', this.onWheel);
    this.dom.removeEventListener('keydown', this.onKeyDown);
    this.dom.removeEventListener('keyup', this.onKeyUp);
    this.dom.removeEventListener('blur', this.onBlur);
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.dragging = true;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.dom.focus();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = event.clientX - this.lastX;
    const dy = event.clientY - this.lastY;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    if (dx === 0 && dy === 0) return;
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
    this.spherical.setFromVector3(offset);
    this.spherical.theta -= dx * 0.005;
    this.spherical.phi = THREE.MathUtils.clamp(
      this.spherical.phi - dy * 0.005,
      0.05,
      Math.PI / 2 - 0.02,
    );
    offset.setFromSpherical(this.spherical);
    this.camera.position.copy(this.target).add(offset);
    this.camera.lookAt(this.target);
  };

  private onPointerUp = (): void => {
    this.dragging = false;
  };

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
    const scale = Math.exp(event.deltaY * 0.001);
    offset.multiplyScalar(scale);
    if (offset.length() < 2) offset.setLength(2);
    if (offset.length() > this.options.maxDistance) offset.setLength(this.options.maxDistance);
    this.camera.position.copy(this.target).add(offset);
    this.camera.lookAt(this.target);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    this.keys.add(event.code);
    if (event.code.startsWith('Arrow') || event.code === 'Space') event.preventDefault();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
  };
}

export class WorldRenderer {
  readonly package: RenderPackage;
  readonly presets!: CameraPreset[];
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene!: THREE.Scene;
  private readonly camera!: THREE.PerspectiveCamera;
  private readonly built!: BuiltWorld;
  private readonly controls!: OrbitCameraController;
  private readonly light!: THREE.DirectionalLight;
  private readonly debugOverlay!: DebugOverlay;
  private readonly store?: WorldStore<WorldUiState>;
  private readonly commandBus?: CommandBus;
  private readonly unregisterCommands: Array<() => void> = [];
  private lastFrameTime = 0;
  private resizeObserver: ResizeObserver | null = null;
  private frameHandle = 0;
  private frameIndex = 0;
  private disposed = false;
  private currentPresetId!: string;
  private lastStats: RenderStats | null = null;
  private lastMainRenderInfo = { calls: 0, triangles: 0 };
  private debugRenderInfo: DebugOverlayRenderInfo | null = null;

  constructor(container: HTMLElement, pkg: RenderPackage, options: WorldRendererOptions = {}) {
    this.container = container;
    this.package = pkg;
    this.store = options.store;
    this.commandBus = options.commandBus;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch (error) {
      throw error;
    }
    this.renderer = renderer;
    let built: BuiltWorld | null = null;
    let debugOverlay: DebugOverlay | null = null;
    try {
      built = buildWorld(pkg);
      this.built = built;
      this.presets = buildCameraPresets(pkg);
      this.currentPresetId = options.initialPreset ?? this.presets[0]?.id ?? '';
      const mapSize = pkg.terrain.size;

      const width = Math.max(container.clientWidth, 1);
      const height = Math.max(container.clientHeight, 1);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(width, height);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.0;
      this.renderer.domElement.style.display = 'block';
      this.renderer.domElement.style.width = '100%';
      this.renderer.domElement.style.height = '100%';
      this.renderer.domElement.tabIndex = 0;
      container.appendChild(this.renderer.domElement);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x9db7d4);
      this.scene.fog = new THREE.Fog(0x9db7d4, mapSize * 0.45, mapSize * 1.55);
      this.scene.add(this.built.group);

      const hemi = new THREE.HemisphereLight(0xdfeeff, 0x40352b, 1.3);
      this.scene.add(hemi);
      this.light = new THREE.DirectionalLight(0xfff2dd, 2.4);
      this.light.position.set(100, 160, 70);
      this.light.castShadow = true;
      this.light.shadow.mapSize.set(2048, 2048);
      this.light.shadow.camera.left = -60;
      this.light.shadow.camera.right = 60;
      this.light.shadow.camera.top = 60;
      this.light.shadow.camera.bottom = -60;
      this.light.shadow.camera.near = 10;
      this.light.shadow.camera.far = 420;
      this.light.shadow.bias = -0.0005;
      this.light.shadow.normalBias = 0.02;
      this.scene.add(this.light);
      this.scene.add(this.light.target);

      this.camera = new THREE.PerspectiveCamera(60, width / height, 0.1, Math.max(1400, mapSize * 2.6));
      this.controls = new OrbitCameraController(this.camera, this.renderer.domElement, {
        maxDistance: Math.max(760, mapSize * 1.9),
        moveSpeed: Math.max(28, mapSize * 0.07),
        sprintSpeed: Math.max(64, mapSize * 0.16),
      });
      const initial =
        this.presets.find((p) => p.id === this.currentPresetId) ?? this.presets[0];
      if (initial) this.applyPresetInternal(initial);

      debugOverlay = new DebugOverlay(pkg);
      this.debugOverlay = debugOverlay;
      if (options.debugLayers) debugOverlay.setLayers(options.debugLayers);
      debugOverlay.setEnabled(options.debug === true);

      this.registerCommands();
      this.setupResize();
      this.installDebugApi();
      window.addEventListener('keydown', this.onDebugKeyDown);

      // 初始发布 ready 状态，后续每帧更新经 WorldStore 10Hz 节流才进入 React。
      if (this.store) {
        this.store.update({
          status: 'ready',
          error: null,
          stats: null,
          presetId: this.currentPresetId,
          presets: this.presets,
          mapId: this.package.mapId,
          debug: debugOverlayStateWithRender(debugOverlay.getState(), null),
        });
        this.store.flushNow();
      }

      this.lastFrameTime = performance.now();
      this.frameHandle = requestAnimationFrame(this.loop);
    } catch (error) {
      if (built) disposeBuiltWorld(built);
      debugOverlay?.dispose();
      this.renderer.dispose();
      this.renderer.domElement.remove();
      throw error;
    }
  }

  setPreset(id: string): boolean {
    const preset = this.presets.find((p) => p.id === id);
    if (!preset) return false;
    this.applyPresetInternal(preset);
    this.publishState();
    return true;
  }

  getStats(): RenderStats | null {
    return this.lastStats;
  }

  getDebug(): DebugOverlayViewState {
    return debugOverlayStateWithRender(this.debugOverlay.getState(), this.debugRenderInfo);
  }

  setDebugEnabled(enabled: boolean): void {
    this.debugOverlay.setEnabled(enabled);
    if (!enabled) this.debugRenderInfo = null;
    this.publishState();
  }

  setDebugLayer(layer: DebugLayerId, visible: boolean): boolean {
    if (!DEBUG_LAYER_IDS.includes(layer)) return false;
    this.debugOverlay.setLayer(layer, visible);
    this.publishState();
    return true;
  }

  toggleDebugLayer(layer: DebugLayerId): boolean {
    if (!DEBUG_LAYER_IDS.includes(layer)) return false;
    const visible = this.debugOverlay.toggleLayer(layer);
    this.publishState();
    return visible;
  }

  private applyPresetInternal(preset: CameraPreset): void {
    this.currentPresetId = preset.id;
    this.controls.applyPreset(preset);
  }

  private registerCommands(): void {
    if (!this.commandBus) return;
    this.unregisterCommands.push(
      this.commandBus.register<string>('camera.setPreset', (presetId) => {
        if (typeof presetId === 'string') this.setPreset(presetId);
      }),
    );
    this.unregisterCommands.push(
      this.commandBus.register<boolean>('debug.setEnabled', (enabled) => {
        if (typeof enabled === 'boolean') this.setDebugEnabled(enabled);
      }),
    );
    this.unregisterCommands.push(
      this.commandBus.register('debug.toggle', () => {
        this.setDebugEnabled(!this.debugOverlay.isEnabled());
      }),
    );
    this.unregisterCommands.push(
      this.commandBus.register<{ layer: DebugLayerId; visible: boolean }>(
        'debug.setLayer',
        (payload) => {
          if (payload && typeof payload === 'object') {
            this.setDebugLayer(payload.layer, payload.visible);
          }
        },
      ),
    );
    this.unregisterCommands.push(
      this.commandBus.register<DebugLayerId>('debug.toggleLayer', (layer) => {
        if (typeof layer === 'string') this.toggleDebugLayer(layer);
      }),
    );
  }

  private setupResize(): void {
    const onResize = () => {
      const width = Math.max(this.container.clientWidth || window.innerWidth || 1, 1);
      const height = Math.max(this.container.clientHeight || window.innerHeight || 1, 1);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height);
    };
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(onResize);
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', onResize);
    }
  }

  private installDebugApi(): void {
    if (typeof window === 'undefined') return;
    const debug: WorldDebugApi = {
      mapId: this.package.mapId,
      getStats: () => this.lastStats,
      setPreset: (id) => this.setPreset(id),
      getPresets: () => this.presets,
      getCamera: () => ({
        position: [
          this.camera.position.x,
          this.camera.position.y,
          this.camera.position.z,
        ],
        target: [
          this.controls.getTarget().x,
          this.controls.getTarget().y,
          this.controls.getTarget().z,
        ],
      }),
      getWorld: () => this.built,
      getRendererInfo: () => ({
        calls: this.lastMainRenderInfo.calls,
        triangles: this.lastMainRenderInfo.triangles,
        geometries: this.renderer.info.memory.geometries,
      }),
      getDebug: () => this.getDebug(),
      setDebugEnabled: (enabled) => this.setDebugEnabled(enabled),
      setDebugLayer: (layer, visible) => this.setDebugLayer(layer, visible),
      toggleDebugLayer: (layer) => this.toggleDebugLayer(layer),
      getDebugRenderInfo: () => this.debugRenderInfo,
    };
    (window as unknown as { __worldDebug?: WorldDebugApi }).__worldDebug = debug;
  }

  private onDebugKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'F3') {
      event.preventDefault();
      this.setDebugEnabled(!this.debugOverlay.isEnabled());
    }
  };

  private publishState(): void {
    if (!this.store) return;
    this.store.update({
      status: 'ready',
      error: null,
      stats: this.lastStats,
      presetId: this.currentPresetId,
      presets: this.presets,
      mapId: this.package.mapId,
      debug: debugOverlayStateWithRender(this.debugOverlay.getState(), this.debugRenderInfo),
    });
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(Math.max((now - this.lastFrameTime) / 1000, 0), 0.1);
    this.lastFrameTime = now;
    this.controls.update(dt);

    // 方向光与阴影相机跟随观察目标，阴影每两帧刷新一次。
    const target = this.controls.getTarget();
    this.light.position.set(target.x + 100, target.y + 160, target.z + 70);
    this.light.target.position.copy(target);
    this.light.target.updateMatrixWorld();
    if (this.frameIndex % 2 === 0) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.frameIndex += 1;

    this.renderer.render(this.scene, this.camera);
    const mainRenderInfo = {
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
    this.lastMainRenderInfo = mainRenderInfo;
    this.lastStats = computeFrameStats(this.built, this.camera, mainRenderInfo);

    // 调试叠加层独立场景渲染：主渲染统计在叠加层渲染前采集，两者互不影响。
    if (this.debugOverlay.isEnabled()) {
      this.renderer.autoClear = false;
      this.renderer.clearDepth();
      this.renderer.render(this.debugOverlay.scene, this.camera);
      this.debugRenderInfo = {
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
      };
      this.renderer.autoClear = true;
    } else {
      this.debugRenderInfo = null;
    }
    this.publishState();
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    for (const unregister of this.unregisterCommands) unregister();
    this.unregisterCommands.length = 0;
    this.resizeObserver?.disconnect();
    window.removeEventListener('keydown', this.onDebugKeyDown);
    this.controls.dispose();
    this.debugOverlay.dispose();
    disposeBuiltWorld(this.built);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    if (typeof window !== 'undefined') {
      const debugWindow = window as unknown as { __worldDebug?: WorldDebugApi };
      if (debugWindow.__worldDebug?.mapId === this.package.mapId) {
        delete debugWindow.__worldDebug;
      }
    }
  }
}
