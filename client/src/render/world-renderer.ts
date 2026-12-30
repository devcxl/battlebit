import * as THREE from 'three';
import { buildCameraPresets } from './camera-presets';
import { buildWorld, disposeBuiltWorld, updateTerrainLod, type BuiltWorld } from './chunk-builder';
import { createWorldLightRig, WORLD_LIGHTING } from './lighting';
import { buildSceneEnvironment, type SceneEnvironment } from './scene-dressing';
import { GoldenSceneOverlay, type GoldenSceneInfo } from './golden-scene';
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
import { EntitiesRenderer, ENTITY_ANIM_VEHICLE } from './entities-renderer';
import { SnapshotInterpolator, type RenderEntity } from './interpolation';
import { VehicleInterpolator, type RenderVehicle } from './vehicle-interpolation';
import { AuthorityFlags } from '../protocol';
import {
  WorldMarkersView,
  computeWorldMarkers,
  type WorldMarkersDebug,
} from './world-markers';
import { BeaconView } from './beacon-view';
import {
  AutoQualityController,
  DynamicResolutionController,
  QUALITY_CONFIGS,
  collectBrowserDetectionInfo,
  computeRenderPixelRatio,
  effectiveRenderSettings,
  loadQualityOverride,
  parseQualityParam,
  resolveQuality,
  saveQualityOverride,
  describeQualityNotice,
  type DegradationStep,
  type EffectiveRenderSettings,
  type QualityDetectionInfo,
  type QualityPreference,
  type QualityTier,
} from './quality';
import { PostProcessPass } from './postprocess';
import { ParticlePool, type ParticlePoolStats } from './particle-pool';
import {
  WeaponLayer,
  isWeaponLayerIsolated,
  verticalFovForHorizontal,
  type LocalPlayerPose,
  type WeaponLayerAnimationDebug,
} from './first-person';
import {
  ADS_FOV_SCALE,
  FirstPersonCameraRig,
  horizontalFovForVertical,
  type CameraShakeOffset,
} from './camera-feel';
import { getGameSettings, type GameSettings } from '../input/settings';
import type { WeaponAnimationConfigPatch } from './weapon-animation';
import type { WeaponFeelDebug } from '../combat/weapon-feel';
import { weaponAnimationTuning } from '../combat/weapon-feel';
import type { CombatFeedbackState } from '../combat/feedback';
import {
  BenchmarkCollector,
  BenchmarkScenario,
  DEFAULT_BENCHMARK_DURATION_MS,
  DEFAULT_BENCHMARK_ENTITIES,
  DEFAULT_BENCHMARK_WARMUP_MS,
  parseBenchmarkParams,
  type BenchmarkEnvironment,
  type BenchmarkParams,
  type BenchmarkReport,
} from './benchmark';
import type { GameSession } from '../net/game-client';
import type { DestructionState, Event, PlaceablesState, SpecialState } from '../protocol';
import {
  DestructionView,
  type DestructionDebugSummary,
  type DestructionPartStatus,
} from '../destruction/destruction-view';
import type { MapSourceOrder, SourceInstanceOrder } from '../destruction/map-data';
import type { RubbleBoxState } from '../protocol';
import { PlaceablesView, type PlaceablesDebugSummary } from '../placeables/placeables-view';
import { SpecialView, type SpecialViewDebug } from './special-view';
import { ReconView, type ReconViewDebug } from './recon-view';
import type { ModelCatalog } from '../models/catalog';
import {
  DEFAULT_CHARACTER_CLASS,
  DEFAULT_WEAPON_ID,
  normalizeClassId,
  normalizeWeaponId,
} from '../models/mappings';

export interface WorldUiState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  stats: RenderStats | null;
  presetId: string;
  presets: CameraPreset[];
  mapId: string;
  debug: DebugOverlayViewState | null;
  quality: {
    tier: QualityTier;
    preference: QualityPreference;
    detectedTier: QualityTier;
    degradationLevel: number;
    resolutionScale: number;
  } | null;
  benchmark: BenchmarkReport | null;
  firstPerson: boolean;
  destruction: DestructionDebugSummary | null;
  /** 自动降档/动态分辨率提示（不打断操作、不覆盖用户显式画质选择）。 */
  qualityNotice: QualityNotice | null;
}

export interface QualityNotice {
  id: number;
  kind: 'degrade' | 'resolution';
  text: string;
  step?: DegradationStep;
  level?: number;
  resolutionScale?: number;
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
    quality: null,
    benchmark: null,
    firstPerson: false,
    destruction: null,
    qualityNotice: null,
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
  urlSearch?: string;
  detection?: QualityDetectionInfo;
  qualityPreference?: QualityPreference;
  disableAutoBenchmark?: boolean;
  /** 地图源实例顺序：用于与服务端破坏位图索引精确对齐。 */
  sourceOrder?: MapSourceOrder | SourceInstanceOrder[] | null;
  /** 预加载的模型目录（App 按需加载后传入；缺省回退 default-catalog）。 */
  modelCatalog?: ModelCatalog;
}

export interface WorldCameraFeelDebug {
  firstPerson: boolean;
  mode: 'foot' | 'vehicle';
  position: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
  horizontalFov: number;
  verticalFov: number;
  targetHorizontalFov: number;
  eyeHeight: number;
  eyeOffset: number;
  landingDip: number;
  sprintBlend: number;
  adsBlend: number;
  shake: CameraShakeOffset;
  hardCutCount: number;
  lastHardCutReason: string;
  reducedMotion: boolean;
  shakeIntensity: number;
  fovSetting: number;
}

export interface WorldWarmupInfo {
  compiled: boolean;
  durationMs: number;
  error: string | null;
  programs: number;
  targets: string[];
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
  setQuality(preference: QualityPreference): void;
  getQuality(): WorldUiState['quality'];
  getQualityNotice(): QualityNotice | null;
  dismissQualityNotice(): void;
  getParticles(): ParticlePoolStats & { triangles: number };
  spawnParticleBurst(count: number, origin?: [number, number, number]): number;
  setParticleStress(enabled: boolean, options?: { origin?: [number, number, number]; count?: number }): ParticlePoolStats;
  getWarmupInfo(): WorldWarmupInfo;
  getGoldenSceneInfo(): GoldenSceneInfo | null;
  getAtmosphereDebug(): {
    background: string;
    backgroundRotation: [number, number, number];
    backgroundIntensity: number;
    environmentIntensity: number;
    environment: string;
    exposure: number;
    fog: { near: number; far: number; color: string } | null;
    sun: { color: string; intensity: number; offset: [number, number, number] };
    skyVisible: boolean | null;
    mountains: { visible: boolean } | null;
    cloudsVisible: boolean | null;
  };
  setFirstPerson(enabled: boolean): void;
  getFirstPerson(): boolean;
  /** #154 手感 B 公共相机震动/镜头上抬偏移接入点（在平滑跟随之后叠加）。 */
  setCameraShakeOffset(offset: Partial<CameraShakeOffset> | null): WorldCameraFeelDebug;
  clearCameraShake(): WorldCameraFeelDebug;
  triggerCameraLanding(strength?: number): WorldCameraFeelDebug;
  getCameraFeelDebug(): WorldCameraFeelDebug;
  setWeaponId(weaponId: string): boolean;
  getWeaponId(): string;
  getWeaponAnimation(): WeaponLayerAnimationDebug;
  triggerWeaponFire(strength?: number): WeaponLayerAnimationDebug;
  triggerWeaponReload(durationSeconds?: number): WeaponLayerAnimationDebug;
  triggerWeaponSwitch(durationSeconds?: number): WeaponLayerAnimationDebug;
  setWeaponAnimationConfig(patch: WeaponAnimationConfigPatch): WeaponLayerAnimationDebug;
  setReducedMotion(enabled: boolean): WeaponLayerAnimationDebug;
  resetWeaponAnimation(): WeaponLayerAnimationDebug;
  /** #154 射击手感/反馈验收接口。 */
  getWeaponFeelDebug(): WeaponFeelDebug | null;
  setWeaponFeelConfig(patch: Record<string, unknown>): WeaponFeelDebug | null;
  getCombatFeedbackDebug(): CombatFeedbackState | null;
  triggerCombatFeedback(
    kind: 'hit' | 'kill' | 'damage' | 'downed' | 'death' | 'explosion',
    options?: { headshot?: boolean; angleDeg?: number; distance?: number },
  ): CombatFeedbackState | null;
  applyCombatFeedbackConfig(patch: Record<string, unknown>): CombatFeedbackState | null;
  setCharacterClass(classId: string): boolean;
  getCharacterClass(): string;
  /** 调试/验收：强制全部远景角色播放指定动画索引（0 idle,1 run,2 fire,3 hit,4 downed,5 death；null 恢复自动）。 */
  setCharacterAnimOverride(index: number | null): void;
  setLocalPose(pose: LocalPlayerPose | null): void;
  runBenchmark(options?: Partial<BenchmarkParams>): boolean;
  getBenchmarkReport(): BenchmarkReport | null;
  exportBenchmarkJson(): string | null;
  isWeaponLayerIsolated(): boolean;
  getModelInfo(): {
    characters: { name: string; fallback: boolean; vatHeight: number; animations: string[] };
    vehicles: { name: string; fallback: boolean; vatHeight: number; animations: string[] };
    weapon: { name: string; fallback: boolean; vertexCount: number; triangleCount: number };
    characterLayers: Record<
      string,
      { name: string; fallback: boolean; vatHeight: number; animations: string[] }
    >;
    vehicleLayers: Record<
      string,
      { name: string; fallback: boolean; vatHeight: number; animations: string[] }
    >;
    weaponLayers: Record<
      string,
      { name: string; fallback: boolean; vatHeight: number; animations: string[] }
    >;
    weaponId: string;
    characterClass: string;
    errors: string[];
  };
  getModelLayerInfo(): Array<{
    kind: 'character' | 'vehicle' | 'weapon';
    id: string;
    key: string;
    model: string;
    fallback: boolean;
    triangles: number;
    active: number;
  }>;
  getMarkerDebug(): WorldMarkersDebug;
  /** 破坏表现调试/状态查询（T22）。 */
  getDestruction(): DestructionDebugSummary;
  getDestructionPart(partId: string): DestructionPartStatus | null;
  getDestructionRubbleBoxes(): RubbleBoxState[];
  getDestructionState(): DestructionState;
  applyDestructionKeyframe(state: DestructionState): boolean;
  applyDestructionEvent(event: Event): boolean;
  debugDestroyPart(partId: string): boolean;
  debugDamagePart(partId: string, remainingHP: number, damage?: number): boolean;
  debugCollapseInstance(instanceId: string, reason?: number, ratio?: number): boolean;
  resetDestruction(): void;
  /** 放置物/工事表现调试/状态查询（T24）。 */
  getPlaceables(): PlaceablesDebugSummary;
  getPlaceablesState(): PlaceablesState;
  applyPlaceablesKeyframe(state: PlaceablesState): boolean;
  applyPlaceableEvent(event: Event): boolean;
  resetPlaceables(): void;
  /** 特殊装备表现调试/状态查询（T25）。 */
  getSpecialEquip(): SpecialViewDebug;
  getReconView(): ReconViewDebug;
  applySpecialState(state: SpecialState): void;
  applySpecialEvent(event: Event): void;
  resetSpecialEquip(): void;
  /** 调试/视觉检查：直接设置相机位置与目标点。 */
  setCamera(position: [number, number, number], target: [number, number, number]): boolean;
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
  enabled = true;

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
    if (!this.enabled) return;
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
    if (!this.enabled) return;
    if (event.button !== 0) return;
    this.dragging = true;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.dom.focus();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging || !this.enabled) return;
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
    if (!this.enabled) return;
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
    if (!this.enabled) return;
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
  private readonly environment!: SceneEnvironment;
  private goldenScene: GoldenSceneOverlay | null = null;
  private goldenLoadPromise: Promise<void> | null = null;
  private weaponLoadPromise: Promise<boolean> | null = null;
  private assetsPreloaded = false;
  private readonly sunOffset = new THREE.Vector3(...WORLD_LIGHTING.sunOffset);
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

  // T12: 占位实体渲染、快照插值、画质/后处理/第一人称/基准
  private readonly entitiesRenderer!: EntitiesRenderer;
  private readonly interpolator!: SnapshotInterpolator;
  private readonly vehicleInterpolator!: VehicleInterpolator;
  private unsubscribeVehicles: (() => void) | null = null;
  private readonly markersView!: WorldMarkersView;
  private readonly beaconView!: BeaconView;
  private readonly weaponLayer!: WeaponLayer;
  private readonly destructionView!: DestructionView;
  private readonly placeablesView!: PlaceablesView;
  private readonly specialView!: SpecialView;
  private readonly reconView!: ReconView;
  private session: GameSession | null = null;
  private unsubscribeSession: (() => void) | null = null;
  private unsubscribeDestructionState: (() => void) | null = null;
  private unsubscribeDestructionEvent: (() => void) | null = null;
  private unsubscribePlaceables: (() => void) | null = null;
  private unsubscribePlaceableEvent: (() => void) | null = null;
  private unsubscribeSpecialState: (() => void) | null = null;
  private unsubscribeSpecialEvent: (() => void) | null = null;
  private unsubscribeReconState: (() => void) | null = null;
  private unsubscribeReconEvent: (() => void) | null = null;
  private firstPersonEnabled = false;
  private fallbackLocalPose: LocalPlayerPose | null = null;
  private lastFirstPersonAim: { yaw: number; pitch: number } | null = null;
  private lastWeaponFireCount = 0;
  private weaponFireInitialized = false;
  private localWeaponId: string = DEFAULT_WEAPON_ID;
  private localCharacterClass: string = DEFAULT_CHARACTER_CLASS;
  private readonly cameraRig = new FirstPersonCameraRig();
  private gameSettings: GameSettings = getGameSettings();
  private readonly urlReducedMotion: boolean;
  private lastCameraRiding = false;
  private lastCameraVehicleKey = '';
  private lastCameraDead = false;
  private lastCameraPos: { x: number; y: number; z: number } | null = null;
  private lastGrounded = true;
  private lastVerticalSpeed = 0;
  private lastAppliedReducedMotion: boolean | null = null;
  private externalShakeOffset: CameraShakeOffset | null = null;
  private lastWeaponTuningKey = '';

  private readonly detection: QualityDetectionInfo;
  private qualityPreference: QualityPreference = 'auto';
  private tier: QualityTier = 'medium';
  private detectedTier: QualityTier = 'medium';
  private degradationLevel = 0;
  private autoQuality!: AutoQualityController;
  private readonly dynamicResolution = new DynamicResolutionController();
  private effectiveSettings!: EffectiveRenderSettings;
  private postProcess: PostProcessPass | null = null;
  private postProcessFallback = false;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private lastShadowMapSize = 0;

  private readonly particlePool!: ParticlePool;
  private readonly focusVector = new THREE.Vector3();
  private readonly poseById = new Map<number, { x: number; y: number; z: number; yaw?: number }>();
  private qualityNotice: QualityNotice | null = null;
  private qualityNoticeSeq = 0;
  private qualityNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastResolutionNoticeAt = 0;
  private lastUiPublishAt = 0;
  private warmupInfo: WorldWarmupInfo = {
    compiled: false,
    durationMs: 0,
    error: null,
    programs: 0,
    targets: [],
  };

  private benchmarkActive = false;
  private benchmarkScenario: BenchmarkScenario | null = null;
  private benchmarkCollector: BenchmarkCollector | null = null;
  private benchmarkElapsedMs = 0;
  private benchmarkReport: BenchmarkReport | null = null;
  private benchmarkJson: string | null = null;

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
      this.width = width;
      this.height = height;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(width, height);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.info.autoReset = false;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = WORLD_LIGHTING.toneMappingExposure;
      this.renderer.domElement.style.display = 'block';
      this.renderer.domElement.style.width = '100%';
      this.renderer.domElement.style.height = '100%';
      this.renderer.domElement.tabIndex = 0;
      container.appendChild(this.renderer.domElement);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(WORLD_LIGHTING.skyHorizon);
      this.scene.fog = new THREE.Fog(
        WORLD_LIGHTING.fogColor,
        mapSize * 0.45,
        mapSize * 1.85,
      );
      this.scene.add(this.built.group);
      this.environment = buildSceneEnvironment(pkg);
      this.scene.add(this.environment.group);

      const rig = createWorldLightRig();
      this.scene.add(rig.hemi);
      this.light = rig.sun;
      this.scene.add(this.light);
      this.scene.add(this.light.target);

      const goldenSearch =
        options.urlSearch ?? (typeof window !== 'undefined' ? window.location.search : '');
      const goldenSceneEnabled = !/(?:^|[?&])goldenScene=0(?:&|$)/.test(goldenSearch);
      if (pkg.mapId === 'golden-frontline' && goldenSceneEnabled) {
        const overlay = new GoldenSceneOverlay(pkg, {
          renderer: this.renderer,
          scene: this.scene,
          environment: this.environment,
          worldMaterials: this.built.materialCache,
          lowTier: () => this.tier === 'low',
        });
        this.goldenScene = overlay;
        this.scene.add(overlay.group);
        const [sx, sy, sz] = overlay.getSunOffset();
        this.sunOffset.set(sx, sy, sz);
      }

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

      this.entitiesRenderer = new EntitiesRenderer({ catalog: options.modelCatalog });
      this.scene.add(this.entitiesRenderer.group);
      this.interpolator = new SnapshotInterpolator();
      this.vehicleInterpolator = new VehicleInterpolator();
      this.markersView = new WorldMarkersView();
      this.scene.add(this.markersView.group);
      this.beaconView = new BeaconView();
      this.scene.add(this.beaconView.group);
      const reducedSearch =
        options.urlSearch ?? (typeof window !== 'undefined' ? window.location.search : '');
      this.urlReducedMotion = /(?:^|[?&])reducedMotion=1(?:&|$)/.test(reducedSearch);
      const gltfSearch = options.urlSearch ?? (typeof window !== 'undefined' ? window.location.search : '');
      const urlGltfEnabled = !/(?:^|[?&])fpGltf=0(?:&|$)/.test(gltfSearch);
      // V2 high-detail procedural rifle is the default; ?fpAsset=glb keeps the
      // legacy CC0 GLB available as a visual fallback/comparison path.
      const urlLegacyGlb = /(?:^|[?&])fpAsset=glb(?:&|$)/.test(gltfSearch);
      this.weaponLayer = new WeaponLayer({
        fov: this.camera.fov,
        aspect: width / height,
        weaponId: this.localWeaponId,
        reducedMotion: this.urlReducedMotion || this.gameSettings.reducedMotion,
        catalog: options.modelCatalog,
        enableGltf: urlGltfEnabled,
        rifleAssetMode: urlLegacyGlb ? 'glb' : 'v2',
      });
      // CC0 rifle/hands GLB + golden scene assets are preloaded after the
      // quality tier is resolved (so low/software tiers keep their cheaper
      // asset set) and before the loading overlay reports ready.
      this.lastAppliedReducedMotion = null;
      this.destructionView = new DestructionView({
        pkg,
        world: this.built,
        scene: this.scene,
        sourceOrder: options.sourceOrder ?? null,
        groundHeight: (x, z) => this.sampleTerrainHeight(x, z),
      });
      this.placeablesView = new PlaceablesView({
        scene: this.scene,
        onRubble: (boxes) => {
          this.destructionView.addRubbleBoxes(boxes);
        },
      });
      this.specialView = new SpecialView(this.scene);
      this.reconView = new ReconView(this.scene);
      this.particlePool = new ParticlePool({
        capacity: 512,
        lifetimeSeconds: 1.1,
        gravity: 3.5,
        groundHeight: (x, z) => this.sampleTerrainHeight(x, z),
      });
      this.scene.add(this.particlePool.mesh);

      const search =
        options.urlSearch ?? (typeof window !== 'undefined' ? window.location.search : '');
      this.detection = options.detection ?? collectBrowserDetectionInfo(this.renderer);
      const urlPref = parseQualityParam(search);
      const storedPref = loadQualityOverride();
      const resolved = resolveQuality({
        urlPreference: this.qualityPreferenceOverride(urlPref, options.qualityPreference),
        storedPreference: storedPref,
        detection: this.detection,
      });
      this.qualityPreference = resolved.preference;
      this.tier = resolved.tier;
      this.detectedTier = resolved.detectedTier;
      this.degradationLevel = 0;
      this.autoQuality = this.createAutoQuality();

      this.registerCommands();
      this.setupResize();
      this.applySettingsInternal();
      // Start preloading CC0 scene assets + first-person GLB now that the tier
      // is known; preloadAssets() awaits them and compiles shaders while the
      // loading overlay is still visible.
      if (this.goldenScene) this.goldenLoadPromise = this.goldenScene.load();
      if (urlGltfEnabled) this.weaponLoadPromise = this.weaponLayer.loadRifleAsset();
      // Shader/材质预编译由 preloadAssets() 在加载遮罩期间通过 compileAsync
      // 一次完成（覆盖已加载的 CC0 资产与第一人称 GLB），避免构造时同步阻塞
      // 再重复编译。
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
          quality: this.qualitySnapshot(),
          benchmark: null,
          firstPerson: false,
          destruction: this.destructionView.getSummary(),
          qualityNotice: null,
        });
        this.store.flushNow();
      }

      const benchmarkParams = parseBenchmarkParams(search);
      if (benchmarkParams.enabled && !options.disableAutoBenchmark) {
        if (benchmarkParams.quality) {
          this.setQualityPreference(benchmarkParams.quality, false);
        }
        this.startBenchmark(benchmarkParams);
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

  private qualityPreferenceOverride(
    urlPref: QualityPreference | null,
    optionPref: QualityPreference | undefined,
  ): QualityPreference | null {
    if (urlPref) return urlPref;
    return optionPref ?? null;
  }

  private createAutoQuality(): AutoQualityController {
    return new AutoQualityController({
      tier: this.tier,
      onStep: (level, step) => {
        this.degradationLevel = level;
        this.applySettingsInternal();
        this.showQualityNotice('degrade', { level, step });
        this.publishState();
      },
    });
  }

  setPreset(id: string): boolean {
    const preset = this.presets.find((p) => p.id === id);
    if (!preset) return false;
    if (this.firstPersonEnabled) this.setFirstPerson(false);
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

  /** 挂载真实 GameSession：快照流进入插值器，破坏关键帧/事件进入破坏表现层。 */
  attachSession(session: GameSession | null): void {
    if (this.unsubscribeSession) {
      this.unsubscribeSession();
      this.unsubscribeSession = null;
    }
    if (this.unsubscribeVehicles) {
      this.unsubscribeVehicles();
      this.unsubscribeVehicles = null;
    }
    if (this.unsubscribeDestructionState) {
      this.unsubscribeDestructionState();
      this.unsubscribeDestructionState = null;
    }
    if (this.unsubscribeDestructionEvent) {
      this.unsubscribeDestructionEvent();
      this.unsubscribeDestructionEvent = null;
    }
    if (this.unsubscribePlaceables) {
      this.unsubscribePlaceables();
      this.unsubscribePlaceables = null;
    }
    if (this.unsubscribePlaceableEvent) {
      this.unsubscribePlaceableEvent();
      this.unsubscribePlaceableEvent = null;
    }
    if (this.unsubscribeSpecialState) {
      this.unsubscribeSpecialState();
      this.unsubscribeSpecialState = null;
    }
    if (this.unsubscribeSpecialEvent) {
      this.unsubscribeSpecialEvent();
      this.unsubscribeSpecialEvent = null;
    }
    if (this.unsubscribeReconState) {
      this.unsubscribeReconState();
      this.unsubscribeReconState = null;
    }
    if (this.unsubscribeReconEvent) {
      this.unsubscribeReconEvent();
      this.unsubscribeReconEvent = null;
    }
    this.session = session;
    // 会话切换/地图重挂载：硬切相机并重置平滑状态，避免跨局滑屏。
    this.cameraRig.reset(session ? 'session-attach' : 'session-detach');
    this.lastCameraRiding = false;
    this.lastCameraVehicleKey = '';
    this.lastCameraDead = false;
    this.lastCameraPos = null;
    this.lastGrounded = true;
    this.lastVerticalSpeed = 0;
    this.lastFirstPersonAim = null;
    this.destructionView.reset();
    this.placeablesView.reset();
    this.specialView.reset();
    this.reconView.reset();
    this.beaconView.update(null);
    if (!session) {
      this.publishState();
      return;
    }
    this.interpolator.clear();
    this.vehicleInterpolator.clear();
    const latest = session.getLatestSnapshot();
    if (latest) this.interpolator.pushSnapshot(latest, performance.now());
    this.unsubscribeSession = session.onSnapshot((snapshot) => {
      this.interpolator.pushSnapshot(snapshot, performance.now());
    });
    const latestVehicles = session.getVehiclesState();
    if (latestVehicles) {
      this.vehicleInterpolator.pushVehicles(
        latestVehicles.tick,
        latestVehicles.vehicles,
        performance.now(),
      );
    }
    this.unsubscribeVehicles = session.onVehicles((state) => {
      this.vehicleInterpolator.pushVehicles(state.tick, state.vehicles, performance.now());
    });
    this.unsubscribeDestructionState = session.onDestructionState((state) => {
      this.destructionView.applyKeyframe(state);
    });
    this.unsubscribeDestructionEvent = session.onDestructionEvent((event) => {
      this.destructionView.applyEvent(event);
    });
    const latestDestruction = session.getLatestDestructionState();
    if (latestDestruction) this.destructionView.applyKeyframe(latestDestruction);
    this.unsubscribePlaceables = session.onPlaceables((state) => {
      this.placeablesView.applyKeyframe(state);
    });
    this.unsubscribePlaceableEvent = session.onPlaceableEvent((event) => {
      this.placeablesView.applyEvent(event);
    });
    const latestPlaceables = session.getLatestPlaceablesState();
    if (latestPlaceables) this.placeablesView.applyKeyframe(latestPlaceables);
    this.unsubscribeSpecialState = session.onSpecialState((state) => {
      this.specialView.applyState(state);
    });
    this.unsubscribeSpecialEvent = session.onSpecialEvent((event) => {
      this.specialView.applyEvent(event);
    });
    const latestSpecial = session.getSpecialState();
    if (latestSpecial) this.specialView.applyState(latestSpecial);
    this.unsubscribeReconState = session.onReconState((state) => {
      this.reconView.applyState(state);
    });
    this.unsubscribeReconEvent = session.onReconEvent((event) => {
      this.reconView.applyEvent(event);
    });
    const latestRecon = session.getReconState();
    if (latestRecon) this.reconView.applyState(latestRecon);
    this.publishState();
  }

  setQualityPreference(preference: QualityPreference, persist = true): void {
    if (persist) saveQualityOverride(preference);
    const resolved = resolveQuality({
      urlPreference: preference,
      detection: this.detection,
    });
    this.qualityPreference = resolved.preference;
    this.tier = resolved.tier;
    this.detectedTier = resolved.detectedTier;
    this.degradationLevel = 0;
    this.autoQuality = this.createAutoQuality();
    this.dynamicResolution.reset();
    this.lastResolutionNoticeAt = 0;
    this.clearQualityNotice(false);
    this.applySettingsInternal();
    this.publishState();
  }

  setFirstPerson(enabled: boolean): boolean {
    if (enabled && !this.session && !this.fallbackLocalPose) {
      // 无真实会话/本地位姿时给一个调试用默认位姿。
      this.fallbackLocalPose = this.fallbackLocalPose ?? {
        pos: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
      };
    }
    this.firstPersonEnabled = enabled;
    this.controls.enabled = !enabled;
    this.lastFirstPersonAim = null;
    this.cameraRig.reset(enabled ? 'first-person-enter' : 'first-person-exit');
    this.lastCameraRiding = false;
    this.lastCameraVehicleKey = '';
    this.lastCameraDead = false;
    this.lastCameraPos = null;
    this.lastGrounded = true;
    this.lastVerticalSpeed = 0;
    if (enabled) {
      this.controls.presetId = '';
      this.camera.fov = verticalFovForHorizontal(this.gameSettings.fov, this.camera.aspect);
      this.camera.updateProjectionMatrix();
      this.weaponLayer.resetAnimation();
    } else {
      this.camera.fov = 60;
      this.camera.updateProjectionMatrix();
      this.weaponLayer.resetAnimation();
    }
    this.publishState();
    return true;
  }

  setLocalPose(pose: LocalPlayerPose | null): void {
    this.fallbackLocalPose = pose;
  }

  /** 切换本地玩家武器 id（第一人称武器层按 weapon:<id> 替换模型）。 */
  setWeaponId(weaponId: string): boolean {
    const normalized = normalizeWeaponId(weaponId);
    if (!normalized) return false;
    this.localWeaponId = normalized;
    this.weaponLayer.setWeaponId(normalized);
    return true;
  }

  getWeaponId(): string {
    return this.localWeaponId;
  }

  setCharacterClass(classId: string): boolean {
    const normalized = normalizeClassId(classId);
    if (!normalized) return false;
    this.localCharacterClass = normalized;
    return true;
  }

  getCharacterClass(): string {
    return this.localCharacterClass;
  }

  getBenchmarkReport(): BenchmarkReport | null {
    return this.benchmarkReport;
  }

  exportBenchmarkJson(): string | null {
    return this.benchmarkJson;
  }

  /** 启动可复现基准（也由 URL `?benchmark=1&quality=high&entities=256` 自动触发）。 */
  runBenchmark(options: Partial<BenchmarkParams> = {}): boolean {
    const parsed = parseBenchmarkParams(
      typeof window !== 'undefined' ? window.location.search : '',
    );
    const merged: BenchmarkParams = {
      ...parsed,
      enabled: true,
      ...options,
    };
    if (merged.quality) {
      this.setQualityPreference(merged.quality, false);
    }
    return this.startBenchmark(merged);
  }

  private startBenchmark(params: BenchmarkParams): boolean {
    const entities = Math.max(1, Math.min(2048, Math.floor(params.entities ?? DEFAULT_BENCHMARK_ENTITIES)));
    this.benchmarkScenario = new BenchmarkScenario({
      entities,
      vehicles: params.vehicles ?? undefined,
      center: { x: 0, z: 0 },
      groundHeight: (x, z) => this.sampleTerrainHeight(x, z),
    });
    this.benchmarkCollector = new BenchmarkCollector({
      entities,
      vehicles: this.benchmarkScenario.vehicles,
      quality: this.tier,
      durationMs: params.durationMs ?? DEFAULT_BENCHMARK_DURATION_MS,
      warmupMs: params.warmupMs ?? DEFAULT_BENCHMARK_WARMUP_MS,
      seed: 1337,
    });
    this.benchmarkElapsedMs = 0;
    this.benchmarkReport = null;
    this.benchmarkJson = null;
    this.benchmarkActive = true;
    if (this.firstPersonEnabled) this.setFirstPerson(false);
    return true;
  }

  private finishBenchmark(): void {
    if (!this.benchmarkCollector) return;
    const env: BenchmarkEnvironment = {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      gpuRenderer: this.detection.gpuRenderer ?? 'unknown',
      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
      viewport: { width: this.width, height: this.height },
      renderer: this.rendererName(),
      qualityTier: this.tier,
      pixelRatio: this.pixelRatio,
      resolutionScale: this.effectiveResolutionScale(),
      degradationLevel: this.degradationLevel,
      postProcessFallback: this.postProcessFallback,
    };
    const { report, json } = this.benchmarkCollector.buildReport(env);
    if (this.postProcess) {
      const measurement = this.postProcess.getMeasurement();
      report.render.postProcess.fallback = measurement.fallback || this.postProcessFallback;
    }
    this.benchmarkReport = report;
    this.benchmarkJson = json;
    this.benchmarkActive = false;
    if (typeof window !== 'undefined') {
      const w = window as unknown as {
        __renderBenchmark?: BenchmarkReport;
        __renderBenchmarkJson?: string;
      };
      w.__renderBenchmark = report;
      w.__renderBenchmarkJson = json;
    }
    this.publishState();
  }

  private rendererName(): string {
    try {
      const gl = this.renderer.getContext() as WebGLRenderingContext;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      return String(gl.getParameter(gl.RENDERER));
    } catch {
      return 'unknown';
    }
  }

  private sampleTerrainHeight(x: number, z: number): number {
    const terrain = this.package.terrain;
    const n = terrain.samplesPerSide;
    const half = terrain.size / 2;
    const fx = Math.min(Math.max((x + half) / terrain.resolution, 0), n - 1);
    const fz = Math.min(Math.max((z + half) / terrain.resolution, 0), n - 1);
    const ix = Math.min(Math.floor(fx), n - 2);
    const iz = Math.min(Math.floor(fz), n - 2);
    const tx = fx - ix;
    const tz = fz - iz;
    const h00 = terrain.heights[iz * n + ix] ?? 0;
    const h10 = terrain.heights[iz * n + ix + 1] ?? 0;
    const h01 = terrain.heights[(iz + 1) * n + ix] ?? 0;
    const h11 = terrain.heights[(iz + 1) * n + ix + 1] ?? 0;
    return (h00 + (h10 - h00) * tx) * (1 - tz) + (h01 + (h11 - h01) * tx) * tz;
  }

  private applyPresetInternal(preset: CameraPreset): void {
    this.currentPresetId = preset.id;
    this.controls.applyPreset(preset);
  }

  private applySettingsInternal(): void {
    const settings = effectiveRenderSettings(this.tier, this.degradationLevel);
    this.effectiveSettings = settings;

    this.renderer.shadowMap.enabled = settings.shadows;
    this.light.castShadow = settings.shadows;
    this.entitiesRenderer.setShadows(settings.shadows);
    if (this.lastShadowMapSize !== settings.shadowMapSize) {
      this.lastShadowMapSize = settings.shadowMapSize;
      this.light.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize);
      if (this.light.shadow.map) {
        this.light.shadow.map.dispose();
        this.light.shadow.map = null;
      }
    }
    this.renderer.shadowMap.needsUpdate = settings.shadows;

    if (settings.postProcess && !this.postProcessFallback) {
      if (!this.postProcess) {
        this.postProcess = new PostProcessPass({
          width: this.width,
          height: this.height,
          pixelRatio: this.pixelRatio,
          bloom: settings.bloom,
          fxaa: true,
        });
      }
      this.postProcess.setBloom(settings.bloom);
      this.postProcess.setFxaa(settings.fxaa);
    } else if (this.postProcess && (!settings.postProcess || this.postProcessFallback)) {
      this.postProcess.dispose();
      this.postProcess = null;
    }

    if (settings.resolutionScaleCap < 1) {
      this.dynamicResolution.setScale(
        Math.min(this.dynamicResolution.scale, settings.resolutionScaleCap),
      );
    }
    this.applyResolution();
  }

  private effectiveResolutionScale(): number {
    const cap = this.effectiveSettings?.resolutionScaleCap ?? 1;
    return Math.min(this.dynamicResolution.scale, cap);
  }

  private applyResolution(): void {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const ratio = computeRenderPixelRatio({
      tier: this.tier,
      width: this.width,
      height: this.height,
      devicePixelRatio: dpr,
      dynamicScale: this.effectiveResolutionScale(),
    });
    this.pixelRatio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = this.width / Math.max(this.height, 1);
    if (this.firstPersonEnabled) {
      this.camera.fov = verticalFovForHorizontal(this.gameSettings.fov, this.camera.aspect);
    }
    this.camera.updateProjectionMatrix();
    this.weaponLayer.setAspect(this.camera.aspect);
    this.postProcess?.setSize(this.width, this.height, ratio);
  }

  /**
   * Preload golden scene assets + first-person GLB and compile their shaders
   * while the world loading overlay is still visible. Idempotent; resolves
   * even on partial asset failures (procedural fallbacks remain).
   */
  async preloadAssets(
    onProgress?: (fraction: number, label: string) => void,
  ): Promise<void> {
    const tasks: Array<Promise<unknown>> = [];
    if (this.goldenLoadPromise) tasks.push(this.goldenLoadPromise);
    if (this.weaponLoadPromise) tasks.push(this.weaponLoadPromise);
    if (tasks.length > 0) {
      onProgress?.(0.1, '预加载场景资产');
      await Promise.allSettled(tasks);
    }
    if (this.disposed) return;
    this.assetsPreloaded = true;
    onProgress?.(0.65, '编译着色器');
    // Let the loading overlay paint between network/decode and compilation.
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        const timer = setTimeout(resolve, 60);
        requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve();
        });
      } else {
        setTimeout(resolve, 0);
      }
    });
    if (this.disposed) return;
    await this.warmupShadersAsync();
    if (this.disposed) return;
    if (this.goldenLoadPromise || this.weaponLoadPromise) {
      this.assetsPreloaded = true;
    }
    onProgress?.(1, '预加载完成');
    this.publishState();
  }

  private async warmupShadersAsync(): Promise<void> {
    const start = typeof performance !== 'undefined' ? performance.now() : 0;
    const targets: string[] = [];
    let error: string | null = null;
    const renderer = this.renderer as THREE.WebGLRenderer & {
      compileAsync?: (scene: THREE.Scene, camera: THREE.Camera) => Promise<unknown>;
    };
    try {
      this.camera.updateMatrixWorld();
      this.scene.updateMatrixWorld(true);
      if (typeof renderer.compileAsync === 'function') {
        await renderer.compileAsync(this.scene, this.camera);
        targets.push('world');
        await renderer.compileAsync(this.weaponLayer.scene, this.weaponLayer.camera);
        targets.push('weapon');
        if (this.postProcess) {
          await renderer.compileAsync(this.postProcess.postScene, this.postProcess.postCamera);
          targets.push('postprocess');
        }
      } else {
        this.warmupShaders();
        return;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const end = typeof performance !== 'undefined' ? performance.now() : start;
    this.warmupInfo = {
      compiled: error === null,
      durationMs: Math.max(0, end - start),
      error,
      programs: this.renderer.info?.programs?.length ?? 0,
      targets: targets.length > 0 ? Array.from(new Set([...this.warmupInfo.targets, ...targets])) : this.warmupInfo.targets,
    };
  }

  private warmupShaders(): void {
    const start = typeof performance !== 'undefined' ? performance.now() : 0;
    const targets: string[] = [];
    let error: string | null = null;
    try {
      if (typeof this.renderer.compile === 'function') {
        this.camera.updateMatrixWorld();
        this.scene.updateMatrixWorld(true);
        this.renderer.compile(this.scene, this.camera);
        targets.push('world');
        this.renderer.compile(this.weaponLayer.scene, this.weaponLayer.camera);
        targets.push('weapon');
        if (this.postProcess) {
          this.renderer.compile(this.postProcess.postScene, this.postProcess.postCamera);
          targets.push('postprocess');
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const end = typeof performance !== 'undefined' ? performance.now() : start;
    this.warmupInfo = {
      compiled: error === null,
      durationMs: Math.max(0, end - start),
      error,
      programs: this.renderer.info?.programs?.length ?? 0,
      targets,
    };
  }

  private showQualityNotice(
    kind: 'degrade' | 'resolution',
    detail: { level?: number; step?: DegradationStep; resolutionScale?: number } = {},
  ): void {
    this.qualityNoticeSeq += 1;
    const notice: QualityNotice = {
      id: this.qualityNoticeSeq,
      kind,
      text: describeQualityNotice({
        kind,
        step: detail.step,
        level: detail.level,
        resolutionScale: detail.resolutionScale,
      }),
      step: detail.step,
      level: detail.level,
      resolutionScale: detail.resolutionScale,
    };
    this.qualityNotice = notice;
    if (this.qualityNoticeTimer !== null) clearTimeout(this.qualityNoticeTimer);
    this.qualityNoticeTimer = setTimeout(() => {
      this.qualityNoticeTimer = null;
      if (this.disposed) return;
      if (this.qualityNotice?.id === notice.id) {
        this.qualityNotice = null;
        this.publishState();
      }
    }, 5000);
  }

  private clearQualityNotice(publish = true): void {
    if (this.qualityNoticeTimer !== null) {
      clearTimeout(this.qualityNoticeTimer);
      this.qualityNoticeTimer = null;
    }
    this.qualityNotice = null;
    if (publish) this.publishState();
  }

  private qualitySnapshot(): WorldUiState['quality'] {
    return {
      tier: this.tier,
      preference: this.qualityPreference,
      detectedTier: this.detectedTier,
      degradationLevel: this.degradationLevel,
      resolutionScale: this.effectiveResolutionScale(),
    };
  }

  private registerCommands(): void {
    if (!this.commandBus) return;
    this.unregisterCommands.push(
      this.commandBus.register<string>('camera.setPreset', (presetId) => {
        if (typeof presetId === 'string') this.setPreset(presetId);
      }),
      this.commandBus.register<QualityPreference>('quality.set', (preference) => {
        if (preference === 'auto' || preference === 'low' || preference === 'medium' || preference === 'high') {
          this.setQualityPreference(preference);
        }
      }),
      this.commandBus.register<boolean>('camera.setFirstPerson', (enabled) => {
        this.setFirstPerson(Boolean(enabled));
      }),
      this.commandBus.register<Partial<BenchmarkParams> | undefined>('benchmark.run', (options) => {
        this.runBenchmark(options ?? {});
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
      this.width = Math.max(this.container.clientWidth || window.innerWidth || 1, 1);
      this.height = Math.max(this.container.clientHeight || window.innerHeight || 1, 1);
      this.applyResolution();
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
      getStats: () => (this.assetsPreloaded ? this.lastStats : null),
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
      setQuality: (preference) => this.setQualityPreference(preference),
      getQuality: () => this.qualitySnapshot(),
      getQualityNotice: () => this.qualityNotice,
      dismissQualityNotice: () => this.clearQualityNotice(),
      getParticles: () => ({
        ...this.particlePool.getStats(),
        triangles: this.particlePool.getActiveTriangleCount(),
      }),
      spawnParticleBurst: (count, origin) => {
        const o = origin ?? [0, 2, 0];
        return this.particlePool.burst(count, { x: o[0], y: o[1], z: o[2] });
      },
      setParticleStress: (enabled, options) => {
        const o = options?.origin;
        this.particlePool.setStress(Boolean(enabled), {
          origin: o ? { x: o[0], y: o[1], z: o[2] } : undefined,
          count: options?.count,
        });
        return this.particlePool.getStats();
      },
      getWarmupInfo: () => ({ ...this.warmupInfo, targets: [...this.warmupInfo.targets] }),
      getGoldenSceneInfo: () => (this.goldenScene ? this.goldenScene.getInfo() : null),
      getAtmosphereDebug: () => {
        const bg = this.scene.background as THREE.Texture | THREE.Color | null;
        const sky = this.scene.getObjectByName('sky:dome');
        const mountains = this.scene.getObjectByName('environment:mountains');
        const clouds = this.scene.getObjectByName('environment:clouds');
        return {
          background: bg && (bg as THREE.Texture).isTexture ? 'texture' : bg && (bg as THREE.Color).isColor ? `color:${(bg as THREE.Color).getHexString()}` : 'none',
          backgroundRotation: [this.scene.backgroundRotation.x, this.scene.backgroundRotation.y, this.scene.backgroundRotation.z],
          backgroundIntensity: this.scene.backgroundIntensity,
          environmentIntensity: this.scene.environmentIntensity,
          environment: this.scene.environment ? 'texture' : 'none',
          exposure: this.renderer.toneMappingExposure,
          fog: this.scene.fog instanceof THREE.Fog ? { near: this.scene.fog.near, far: this.scene.fog.far, color: this.scene.fog.color.getHexString() } : null,
          sun: { color: this.light.color.getHexString(), intensity: this.light.intensity, offset: [this.sunOffset.x, this.sunOffset.y, this.sunOffset.z] },
          skyVisible: sky ? sky.visible : null,
          mountains: mountains ? { visible: mountains.visible } : null,
          cloudsVisible: clouds ? clouds.visible : null,
        };
      },
      setFirstPerson: (enabled) => {
        this.setFirstPerson(enabled);
      },
      getFirstPerson: () => this.firstPersonEnabled,
      setCameraShakeOffset: (offset) => {
        this.externalShakeOffset = offset
          ? {
              x: offset.x ?? 0,
              y: offset.y ?? 0,
              z: offset.z ?? 0,
              pitch: offset.pitch ?? 0,
              yaw: offset.yaw ?? 0,
              roll: offset.roll ?? 0,
            }
          : null;
        this.applyCameraShake();
        return this.cameraFeelDebug();
      },
      clearCameraShake: () => {
        this.externalShakeOffset = null;
        this.applyCameraShake();
        return this.cameraFeelDebug();
      },
      triggerCameraLanding: (strength) => {
        this.cameraRig.triggerLanding(strength ?? 1);
        return this.cameraFeelDebug();
      },
      getCameraFeelDebug: () => this.cameraFeelDebug(),
      setWeaponId: (weaponId) => this.setWeaponId(weaponId),
      getWeaponId: () => this.localWeaponId,
      getWeaponAnimation: () => this.weaponLayer.getAnimationDebug(),
      triggerWeaponFire: (strength) => {
        this.weaponLayer.notifyFire(strength ?? 1);
        return this.weaponLayer.getAnimationDebug();
      },
      triggerWeaponReload: (durationSeconds) => {
        this.weaponLayer.debugTriggerReload(durationSeconds);
        return this.weaponLayer.getAnimationDebug();
      },
      triggerWeaponSwitch: (durationSeconds) => {
        this.weaponLayer.notifyWeaponChanged(durationSeconds);
        return this.weaponLayer.getAnimationDebug();
      },
      setWeaponAnimationConfig: (patch) => {
        this.weaponLayer.setAnimationConfig(patch);
        return this.weaponLayer.getAnimationDebug();
      },
      setReducedMotion: (enabled) => {
        this.weaponLayer.setReducedMotion(Boolean(enabled));
        return this.weaponLayer.getAnimationDebug();
      },
      resetWeaponAnimation: () => {
        this.weaponLayer.resetAnimation();
        return this.weaponLayer.getAnimationDebug();
      },
      getWeaponFeelDebug: () => this.session?.getWeaponFeelDebug?.() ?? null,
      setWeaponFeelConfig: (patch) => {
        if (!this.session) return null;
        return this.session.setWeaponFeelConfig(patch as never);
      },
      getCombatFeedbackDebug: () => this.session?.combat.getFeedbackState() ?? null,
      triggerCombatFeedback: (kind, options) => {
        if (!this.session) return null;
        const fb = this.session.combat.getFeedbackController();
        const angle = options?.angleDeg ?? 0;
        switch (kind) {
          case 'hit':
            fb.onLocalHit(Boolean(options?.headshot));
            break;
          case 'kill':
            fb.onLocalKill(Boolean(options?.headshot));
            break;
          case 'damage':
            fb.onLocalDamaged(angle);
            break;
          case 'downed':
            fb.onLocalDowned(angle);
            break;
          case 'death':
            fb.onLocalDeath(angle);
            break;
          case 'explosion':
            fb.onExplosion(options?.distance ?? 0);
            break;
          default:
            break;
        }
        return this.session.combat.getFeedbackState();
      },
      applyCombatFeedbackConfig: (patch) => {
        if (!this.session) return null;
        this.session.combat.getFeedbackController().setConfig(patch as never);
        return this.session.combat.getFeedbackState();
      },
      setCharacterClass: (classId) => this.setCharacterClass(classId),
      getCharacterClass: () => this.localCharacterClass,
      setCharacterAnimOverride: (index) => this.entitiesRenderer.setCharacterAnimOverride(index),
      setLocalPose: (pose) => this.setLocalPose(pose),
      runBenchmark: (options) => this.runBenchmark(options),
      getBenchmarkReport: () => this.benchmarkReport,
      exportBenchmarkJson: () => this.benchmarkJson,
      isWeaponLayerIsolated: () => isWeaponLayerIsolated(this.weaponLayer, this.scene),
      getModelInfo: () => {
        const entityModels = this.entitiesRenderer.getModelInfo();
        return {
          characters: entityModels.characters,
          vehicles: entityModels.vehicles,
          weapon: this.weaponLayer.getModelInfo(),
          characterLayers: entityModels.characterLayers,
          vehicleLayers: entityModels.vehicleLayers,
          weaponLayers: entityModels.weaponLayers,
          weaponId: this.localWeaponId,
          characterClass: this.localCharacterClass,
          errors: [
            ...this.entitiesRenderer.modelErrors,
            ...this.weaponLayer.modelErrors,
          ],
        };
      },
      getModelLayerInfo: () => this.entitiesRenderer.getLayerInfo(),
      getMarkerDebug: () => this.markersView.getDebug(),
      getPlaceables: () => this.placeablesView.getSummary(),
      getPlaceablesState: () => ({
        tick: this.placeablesView.mirror.getTick(),
        placeables: this.placeablesView.getEntries(),
      }),
      applyPlaceablesKeyframe: (state) => this.placeablesView.applyKeyframe(state),
      applyPlaceableEvent: (event) => this.placeablesView.applyEvent(event),
      resetPlaceables: () => this.placeablesView.reset(),
      getSpecialEquip: () => this.specialView.getSummary(),
      getReconView: () => this.reconView.getSummary(),
      applySpecialState: (state) => this.specialView.applyState(state),
      applySpecialEvent: (event) => this.specialView.applyEvent(event),
      resetSpecialEquip: () => this.specialView.reset(),
      getDestruction: () => this.destructionView.getSummary(),
      getDestructionPart: (partId) => this.destructionView.getPartStatus(partId),
      getDestructionRubbleBoxes: () => this.destructionView.getRubbleBoxes(),
      getDestructionState: () => this.destructionView.getKeyframeState(),
      applyDestructionKeyframe: (state) => this.destructionView.applyKeyframe(state),
      applyDestructionEvent: (event) => this.destructionView.applyEvent(event),
      debugDestroyPart: (partId) => this.destructionView.debugDestroyPart(partId),
      debugDamagePart: (partId, remainingHP, damage) =>
        this.destructionView.debugDamagePart(partId, remainingHP, damage),
      debugCollapseInstance: (instanceId, reason, ratio) =>
        this.destructionView.debugCollapseInstance(instanceId, reason, ratio),
      resetDestruction: () => this.destructionView.reset(),
      setCamera: (position, target) => {
        if (this.firstPersonEnabled) this.setFirstPerson(false);
        this.controls.applyPreset({
          id: 'debug',
          label: 'debug',
          position,
          target,
        });
        this.controls.presetId = 'debug';
        this.currentPresetId = 'debug';
        this.publishState();
        return true;
      },
    };
    (window as unknown as { __worldDebug?: WorldDebugApi }).__worldDebug = debug;
  }

  private onDebugKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'F3') {
      event.preventDefault();
      this.setDebugEnabled(!this.debugOverlay.isEnabled());
    }
  };

  private applyCameraShake(): void {
    const fb = this.session?.combat.getShakeOffset?.() ?? null;
    const feel = this.session?.getWeaponFeelDebug?.() ?? null;
    const ext = this.externalShakeOffset;
    const combined: CameraShakeOffset = {
      x: (ext?.x ?? 0) + (fb?.x ?? 0),
      y: (ext?.y ?? 0) + (fb?.y ?? 0),
      z: (ext?.z ?? 0) + (fb?.z ?? 0),
      pitch: (ext?.pitch ?? 0) + (fb?.pitch ?? 0) + (feel?.cameraKickPitch ?? 0),
      yaw: (ext?.yaw ?? 0) + (fb?.yaw ?? 0) + (feel?.cameraKickYaw ?? 0),
      roll: (ext?.roll ?? 0) + (fb?.roll ?? 0),
    };
    this.cameraRig.setShakeOffset(combined);
  }

  private syncWeaponAnimationTuning(): void {
    const weapon = this.session?.getActiveWeaponConfig?.() ?? null;
    if (!weapon) return;
    const key = `${weapon.id}:${weapon.numericId}:${weapon.adsTime}:${weapon.reloadTime}:${weapon.switchTime}:${weapon.recoil.pitch}:${weapon.recoil.yaw}`;
    if (key === this.lastWeaponTuningKey) return;
    this.lastWeaponTuningKey = key;
    this.weaponLayer.setAnimationConfig(weaponAnimationTuning(weapon));
  }

  private applyGameSettingsIfChanged(): void {
    const next = getGameSettings();
    if (next !== this.gameSettings) {
      this.gameSettings = next;
    }
    const reduced = this.gameSettings.reducedMotion || this.urlReducedMotion;
    if (reduced !== this.lastAppliedReducedMotion) {
      this.lastAppliedReducedMotion = reduced;
      this.weaponLayer.setReducedMotion(reduced);
    }
  }

  private cameraFeelDebug(): WorldCameraFeelDebug {
    const debug = this.cameraRig.getDebug();
    const pose = debug.lastPose;
    const targetFov = this.gameSettings.fov;
    return {
      firstPerson: this.firstPersonEnabled,
      mode: debug.mode,
      position: pose?.position ?? [
        this.camera.position.x,
        this.camera.position.y,
        this.camera.position.z,
      ],
      yaw: pose?.yaw ?? this.camera.rotation.y,
      pitch: pose?.pitch ?? this.camera.rotation.x,
      roll: pose?.roll ?? this.camera.rotation.z,
      horizontalFov:
        pose?.horizontalFov ??
        horizontalFovForVertical(this.camera.fov, this.camera.aspect),
      verticalFov: pose?.verticalFov ?? this.camera.fov,
      targetHorizontalFov: targetFov,
      eyeHeight: pose?.eyeHeight ?? 1.62,
      eyeOffset: pose?.eyeOffset ?? 0,
      landingDip: debug.landingDip,
      sprintBlend: debug.sprintBlend,
      adsBlend: debug.adsBlend,
      shake: debug.shake,
      hardCutCount: debug.hardCutCount,
      lastHardCutReason: debug.lastHardCutReason,
      reducedMotion: this.gameSettings.reducedMotion || this.urlReducedMotion,
      shakeIntensity: this.gameSettings.shakeIntensity,
      fovSetting: this.gameSettings.fov,
    };
  }

  private publishState(): void {
    if (typeof performance !== 'undefined') this.lastUiPublishAt = performance.now();
    if (!this.store) return;
    this.store.update({
      status: 'ready',
      error: null,
      stats: this.lastStats,
      presetId: this.currentPresetId,
      presets: this.presets,
      mapId: this.package.mapId,
      debug: debugOverlayStateWithRender(this.debugOverlay.getState(), this.debugRenderInfo),
      quality: this.qualitySnapshot(),
      benchmark: this.benchmarkReport,
      firstPerson: this.firstPersonEnabled,
      destruction: this.destructionView.getSummary(),
      qualityNotice: this.qualityNotice,
    });
  }

  private syncWorldMarkers(
    sampled: ReturnType<SnapshotInterpolator['sampleTick']>,
    localId: number | null,
    _now: number,
  ): void {
    const match = this.session?.getMatchState() ?? null;
    const localPose = this.session?.getLocalPose() ?? null;
    const localEntity = localId !== null ? sampled.find((e) => e.id === localId) ?? null : null;
    const origin = localPose?.pos ?? localEntity?.pos ?? null;
    const markers = computeWorldMarkers({
      entities: sampled,
      localId,
      localTeam: match?.team ?? 0,
      match,
      origin,
      markerState: this.session?.getMarkerState() ?? null,
      beaconState: this.session?.getBeaconState() ?? null,
    });
    this.markersView.update(markers);
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.loop);
    const now = performance.now();
    const rawFrameMs = now - this.lastFrameTime;
    const dt = Math.min(Math.max(rawFrameMs / 1000, 0), 0.1);
    this.lastFrameTime = now;
    this.applyGameSettingsIfChanged();

    const sampled = this.benchmarkActive ? [] : this.interpolator.sampleAt(now);
    const sampledVehicles = this.benchmarkActive ? [] : this.vehicleInterpolator.sampleAt(now);
    const localId = this.session?.predictor.playerId ?? null;
    const sampledLocalEntity =
      localId !== null ? sampled.find((e) => e.id === localId) ?? null : null;
    // Sync first-person weapon model with the server-confirmed active weapon
    // (loadout/weapon switch/respawn), unless a debug/session override is active.
    if (this.session) {
      const sessionWeaponId = this.session.getLocalWeaponId?.() ?? null;
      if (sessionWeaponId && sessionWeaponId !== this.localWeaponId) {
        this.setWeaponId(sessionWeaponId);
      }
      this.syncWeaponAnimationTuning();
    }

    let localPose: LocalPlayerPose | null = null;
    if (this.firstPersonEnabled) {
      const sessionPose = this.session?.getLocalPose() ?? null;
      const ridingFlag =
        sampledLocalEntity !== null &&
        (sampledLocalEntity.flags & AuthorityFlags.Riding) !== 0;
      const riding = ridingFlag || Boolean(sessionPose?.riding);
      // 硬切规则：进出载具/切换座位/阵亡重生/传送时重置平滑，避免滑屏。
      if (riding !== this.lastCameraRiding) {
        this.cameraRig.reset(riding ? 'vehicle-enter' : 'vehicle-exit');
        this.lastCameraRiding = riding;
        this.lastCameraVehicleKey = '';
        this.lastCameraPos = null;
      }
      const vehiclesState = this.session?.getVehiclesState();
      let localVehicleId: number | null = null;
      let localSeat: number | null = null;
      if (riding && vehiclesState && localId !== null) {
        const localVehicle = vehiclesState.vehicles.find((v) =>
          v.seats.some((s) => s.playerId === localId),
        );
        if (localVehicle) {
          localVehicleId = localVehicle.id;
          const seat = localVehicle.seats.find((s) => s.playerId === localId);
          localSeat = seat?.seat ?? null;
        }
      }
      const vehicleKey = localVehicleId !== null ? `${localVehicleId}:${localSeat ?? 0}` : '';
      if (
        riding &&
        vehicleKey &&
        this.lastCameraVehicleKey &&
        vehicleKey !== this.lastCameraVehicleKey
      ) {
        this.cameraRig.reset('vehicle-seat');
      }
      this.lastCameraVehicleKey = vehicleKey;
      const life = this.session?.getLocalLifeState?.() ?? { dead: false, downed: false };
      if (life.dead !== this.lastCameraDead) {
        this.cameraRig.reset(life.dead ? 'death' : 'respawn');
        this.lastCameraDead = life.dead;
        this.lastCameraPos = null;
      }
      if (riding && (sampledLocalEntity || sessionPose)) {
        // 乘坐载具时不预测：相机跟随插值后的服务器座位位姿 + 载具飞行 roll。
        let vehicleRoll = 0;
        if (vehiclesState && localId !== null) {
          const localVehicle = vehiclesState.vehicles.find((v) =>
            v.seats.some((s) => s.playerId === localId),
          );
          if (localVehicle) {
            const sampledVehicle = sampledVehicles.find((v) => v.id === localVehicle.id);
            vehicleRoll = sampledVehicle?.roll ?? 0;
          }
        }
        const base = sampledLocalEntity ?? sessionPose!;
        localPose = {
          pos: base.pos,
          yaw: base.yaw,
          pitch: base.pitch,
          roll: vehicleRoll,
          aiming: Boolean(sessionPose?.aiming),
          sprinting: false,
          eyeHeight: 0.95,
        };
        this.lastCameraPos = { ...base.pos };
      } else {
        localPose = sessionPose ?? this.fallbackLocalPose;
      }
      if (localPose) {
        if (!riding && this.lastCameraPos) {
          const dx = localPose.pos.x - this.lastCameraPos.x;
          const dy = localPose.pos.y - this.lastCameraPos.y;
          const dz = localPose.pos.z - this.lastCameraPos.z;
          if (Math.hypot(dx, dy, dz) > 1.5) {
            // 传送/重生/地图重挂载导致的瞬移硬切。
            this.cameraRig.reset('teleport');
          }
        }
        if (!riding) {
          this.lastCameraPos = { ...localPose.pos };
        }
        const grounded = localPose.grounded ?? true;
        if (grounded && !this.lastGrounded && this.lastVerticalSpeed < -1.5) {
          this.cameraRig.triggerLanding(Math.min(1, Math.abs(this.lastVerticalSpeed) / 9));
        }
        this.lastGrounded = grounded;
        this.lastVerticalSpeed = localPose.verticalSpeed ?? 0;
        const reducedMotion = this.gameSettings.reducedMotion || this.urlReducedMotion;
        this.applyCameraShake();
        const pose = this.cameraRig.update(
          dt,
          {
            pos: localPose.pos,
            yaw: localPose.yaw,
            pitch: localPose.pitch,
            roll: localPose.roll ?? 0,
            eyeHeight: localPose.eyeHeight ?? 1.62,
            sprinting: Boolean(localPose.sprinting),
            aiming: Boolean(localPose.aiming),
            mode: riding ? 'vehicle' : 'foot',
            baseFovDeg: this.gameSettings.fov,
            aspect: this.camera.aspect,
            adsFovScale: ADS_FOV_SCALE,
            adsDurationSeconds:
              this.session?.getActiveWeaponConfig?.()?.adsTime ?? undefined,
          },
          {
            reducedMotion,
            shakeIntensity: this.gameSettings.shakeIntensity,
          },
        );
        this.camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
        this.camera.rotation.order = 'YXZ';
        this.camera.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
        if (Math.abs(this.camera.fov - pose.verticalFov) > 1e-4) {
          this.camera.fov = pose.verticalFov;
          this.camera.updateProjectionMatrix();
        }
        this.camera.updateMatrixWorld();
        this.weaponLayer.setAiming(Boolean(localPose.aiming));
        const weaponState = this.session?.getLocalWeaponAnimationState?.() ?? null;
        if (weaponState) {
          if (!this.weaponFireInitialized) {
            this.lastWeaponFireCount = weaponState.fireCount;
            this.weaponFireInitialized = true;
          }
          const shots = Math.max(0, weaponState.fireCount - this.lastWeaponFireCount);
          this.lastWeaponFireCount = weaponState.fireCount;
          for (let i = 0; i < shots; i += 1) this.weaponLayer.notifyFire();
        }
        let lookDeltaYaw = 0;
        let lookDeltaPitch = 0;
        if (this.lastFirstPersonAim) {
          let dyaw = localPose.yaw - this.lastFirstPersonAim.yaw;
          while (dyaw > Math.PI) dyaw -= Math.PI * 2;
          while (dyaw < -Math.PI) dyaw += Math.PI * 2;
          lookDeltaYaw = dyaw;
          lookDeltaPitch = localPose.pitch - this.lastFirstPersonAim.pitch;
        }
        this.lastFirstPersonAim = { yaw: localPose.yaw, pitch: localPose.pitch };
        const speed = sampledLocalEntity
          ? Math.hypot(sampledLocalEntity.vel.x, sampledLocalEntity.vel.z)
          : 0;
        const hitStopScale = this.session?.combat.getHitStopTimeScale?.() ?? 1;
        this.weaponLayer.update(dt * hitStopScale, {
          speed,
          sprinting: Boolean(localPose.sprinting),
          lookDeltaYaw,
          lookDeltaPitch,
          reloading: weaponState?.reloading ?? false,
          reloadDuration: weaponState?.reloadDuration,
          switching: weaponState?.switching ?? false,
          switchDuration: weaponState?.switchDuration,
          reducedMotion,
        });
      }
    } else {
      this.controls.update(dt);
    }

    const focus = this.firstPersonEnabled && localPose
      ? this.focusVector.set(this.camera.position.x, this.camera.position.y, this.camera.position.z)
      : this.controls.getTarget();
    this.light.position.set(
      focus.x + this.sunOffset.x,
      focus.y + this.sunOffset.y,
      focus.z + this.sunOffset.z,
    );
    this.light.target.position.copy(focus);
    this.light.target.updateMatrixWorld();
    const shadowFrames = Math.max(1, this.effectiveSettings.shadowUpdateFrames);
    if (this.effectiveSettings.shadows && this.frameIndex % shadowFrames === 0) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.benchmarkActive && this.benchmarkScenario) {
      const entities = this.benchmarkScenario.sample(this.benchmarkElapsedMs);
      this.entitiesRenderer.update(entities, {
        elapsedSeconds: this.benchmarkElapsedMs / 1000,
      });
      this.markersView.update([]);
      this.benchmarkElapsedMs += Math.max(rawFrameMs, 0);
    } else {
      const localClass = normalizeClassId(this.session?.getLoadoutState()?.classId);
      if (localClass && localClass !== this.localCharacterClass) {
        this.localCharacterClass = localClass;
      }
      const withClasses =
        this.session === null
          ? sampled
          : sampled.map((entity) => {
              const classId = this.session?.getPlayerClass(entity.id);
              return classId ? { ...entity, classId } : entity;
            });
      const renderEntities = withClasses.concat(sampledVehicles.map(vehicleRenderEntity));
      this.entitiesRenderer.update(renderEntities, {
        hideLocalId: this.firstPersonEnabled ? localId : null,
        elapsedSeconds: now / 1000,
      });
      this.syncWorldMarkers(withClasses, localId, now);
      this.beaconView.update(this.session?.getBeaconState() ?? null);
    }
    this.destructionView.update(dt);
    this.particlePool.update(dt);
    this.placeablesView.update(dt);
    const poseById = this.poseById;
    poseById.clear();
    for (const entity of sampled) {
      poseById.set(entity.id, { x: entity.pos.x, y: entity.pos.y, z: entity.pos.z, yaw: entity.yaw });
    }
    if (localId !== null && localPose) {
      poseById.set(localId, {
        x: localPose.pos.x,
        y: localPose.pos.y,
        z: localPose.pos.z,
        yaw: localPose.yaw,
      });
    }
    this.reconView.update(dt);
    this.specialView.update(dt, {
      localId: localId ?? undefined,
      getActorPose: (id) => {
        const pose = poseById.get(id);
        if (pose) return pose;
        if (id === localId && localPose) {
          return { x: localPose.pos.x, y: localPose.pos.y, z: localPose.pos.z, yaw: localPose.yaw };
        }
        return undefined;
      },
    });
    this.frameIndex += 1;

    updateTerrainLod(this.built, this.camera);
    this.environment.update(this.camera);
    this.goldenScene?.update(dt);
    this.renderer.info.reset();
    const usePost =
      this.effectiveSettings.postProcess &&
      this.postProcess !== null &&
      !this.postProcessFallback;
    let postMs = 0;
    if (usePost && this.postProcess) {
      postMs = this.postProcess.render(this.renderer, this.scene, this.camera);
      if (this.postProcess.fallback) {
        this.postProcessFallback = true;
        this.postProcess.dispose();
        this.postProcess = null;
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    if (this.firstPersonEnabled && localPose) {
      // 主相机负责 ADS/冲刺 FOV；武器层使用 hip FOV 基准再应用自身 ADS fovScale，
      // 避免双重缩放（主相机 ADS 67.4° 与武器层一致）。
      const hipBaseFov = verticalFovForHorizontal(
        this.gameSettings.fov,
        this.camera.aspect,
      );
      this.weaponLayer.render(this.renderer, hipBaseFov);
    }

    const mainRenderInfo = {
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
    this.lastMainRenderInfo = mainRenderInfo;

    // 调试叠加层独立场景渲染：主渲染统计在叠加层渲染前采集，两者互不影响。
    if (this.debugOverlay.isEnabled()) {
      this.renderer.info.reset();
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

    const entityStats = this.entitiesRenderer.getStats();
    this.lastStats = computeFrameStats(
      this.built,
      this.camera,
      mainRenderInfo,
      {
        entities: {
          characters: entityStats.characters,
          vehicles: entityStats.vehicles,
          instancedMeshes: entityStats.characterBatches + entityStats.vehicleBatches,
          drawCalls: entityStats.drawCalls,
          triangles: entityStats.triangles,
        },
        postProcess: usePost ? { lastMs: postMs } : null,
        quality: {
          tier: this.tier,
          preference: this.qualityPreference,
          resolutionScale: this.effectiveResolutionScale(),
          pixelRatio: this.pixelRatio,
          degradationLevel: this.degradationLevel,
        },
        destruction: (() => {
          const render = this.destructionView.getRenderStats();
          return {
            drawCalls: render.drawCalls,
            triangles: render.triangles,
            debrisActive: render.debrisActive,
            debrisCapacity: render.debrisCapacity,
            rubbleBoxes: render.rubbleBoxes,
          };
        })(),
        particles: (() => {
          const stats = this.particlePool.getStats();
          return {
            drawCalls: stats.active > 0 ? 1 : 0,
            triangles: this.particlePool.getActiveTriangleCount(),
            active: stats.active,
            capacity: stats.capacity,
            stress: stats.stress,
          };
        })(),
        goldenScene: this.goldenScene ? this.goldenScene.getRenderStats() : null,
      },
    );

    if (this.benchmarkActive && this.benchmarkCollector) {
      this.benchmarkCollector.setBatches(
        entityStats.characterBatches,
        entityStats.vehicleBatches,
      );
      const done = this.benchmarkCollector.record({
        frameMs: Math.max(rawFrameMs, 0.001),
        drawCalls: this.lastStats.drawCalls,
        triangles: this.lastStats.triangles,
        postProcessMs: usePost ? postMs : 0,
      });
      if (done) this.finishBenchmark();
    } else if (
      rawFrameMs > 0 &&
      rawFrameMs < 1000 &&
      !(typeof document !== 'undefined' && document.visibilityState === 'hidden')
    ) {
      const previousScale = this.effectiveResolutionScale();
      this.autoQuality.sample(rawFrameMs);
      this.dynamicResolution.sample(rawFrameMs);
      const nextScale = this.effectiveResolutionScale();
      if (Math.abs(nextScale - previousScale) > 1e-6) {
        this.applyResolution();
        if (nextScale < previousScale - 1e-6 && now - this.lastResolutionNoticeAt > 8000) {
          this.lastResolutionNoticeAt = now;
          this.showQualityNotice('resolution', { resolutionScale: nextScale });
          this.publishState();
        }
      }
    }

    // UI 状态树按 10Hz 抽样构建（WorldStore 本身另有 10Hz 尾沿节流），
    // 避免每帧构造破坏汇总/调试快照等大对象造成 GC 峰值。
    if (now - this.lastUiPublishAt >= 100) {
      this.publishState();
    }
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.qualityNoticeTimer !== null) {
      clearTimeout(this.qualityNoticeTimer);
      this.qualityNoticeTimer = null;
    }
    cancelAnimationFrame(this.frameHandle);
    for (const unregister of this.unregisterCommands) unregister();
    this.unregisterCommands.length = 0;
    if (this.unsubscribeSession) {
      this.unsubscribeSession();
      this.unsubscribeSession = null;
    }
    if (this.unsubscribeVehicles) {
      this.unsubscribeVehicles();
      this.unsubscribeVehicles = null;
    }
    if (this.unsubscribeDestructionState) {
      this.unsubscribeDestructionState();
      this.unsubscribeDestructionState = null;
    }
    if (this.unsubscribeDestructionEvent) {
      this.unsubscribeDestructionEvent();
      this.unsubscribeDestructionEvent = null;
    }
    if (this.unsubscribePlaceables) {
      this.unsubscribePlaceables();
      this.unsubscribePlaceables = null;
    }
    if (this.unsubscribePlaceableEvent) {
      this.unsubscribePlaceableEvent();
      this.unsubscribePlaceableEvent = null;
    }
    if (this.unsubscribeSpecialState) {
      this.unsubscribeSpecialState();
      this.unsubscribeSpecialState = null;
    }
    if (this.unsubscribeSpecialEvent) {
      this.unsubscribeSpecialEvent();
      this.unsubscribeSpecialEvent = null;
    }
    if (this.unsubscribeReconState) {
      this.unsubscribeReconState();
      this.unsubscribeReconState = null;
    }
    if (this.unsubscribeReconEvent) {
      this.unsubscribeReconEvent();
      this.unsubscribeReconEvent = null;
    }
    this.resizeObserver?.disconnect();
    window.removeEventListener('keydown', this.onDebugKeyDown);
    this.controls.dispose();
    this.debugOverlay.dispose();
    this.goldenScene?.dispose();
    this.goldenScene = null;
    this.environment.dispose();
    this.postProcess?.dispose();
    this.postProcess = null;
    this.weaponLayer.dispose();
    this.entitiesRenderer.dispose();
    this.destructionView.dispose();
    this.placeablesView.dispose();
    this.specialView.dispose();
    this.reconView.dispose();
    this.markersView.dispose();
    this.beaconView.dispose();
    this.particlePool.dispose();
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

function vehicleRenderEntity(vehicle: RenderVehicle): RenderEntity {
  const fx = -Math.sin(vehicle.yaw);
  const fz = -Math.cos(vehicle.yaw);
  return {
    // Offset synthetic IDs so they never collide with player entity IDs
    // (hideLocalId only ever matches the local player ID).
    id: 0x40000000 + vehicle.id,
    pos: vehicle.pos,
    yaw: vehicle.yaw,
    pitch: vehicle.pitch,
    roll: vehicle.roll,
    vel: { x: fx * vehicle.speed, y: vehicle.verticalSpeed, z: fz * vehicle.speed },
    team: vehicle.team,
    health: Math.min(255, Math.max(0, Math.round(vehicle.health))),
    armor: 0,
    anim: ENTITY_ANIM_VEHICLE,
    flags: 0,
    vehicleType: vehicle.type,
  };
}

export { QUALITY_CONFIGS };
