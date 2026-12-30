import {
  AuthorityFlags,
  Button,
  EventKind,
  MatchStatus,
  MessageType,
  PROTOCOL_VERSION,
  decodeAuthorityState,
  decodeDestructionState,
  decodeErrorMessage,
  decodeEvent,
  decodeHandshakeAck,
  decodeLoadoutState,
  decodeMatchState,
  decodeMedicalState,
  decodePlaceablesState,
  decodeBeaconState,
  decodeSpecialState,
  decodeReconState,
  decodeSnapshot,
  decodeSnapshotHeader,
  decodeSquadState,
  decodeVehiclesState,
  decodeVoiceFrame,
  encodeVoiceWsMessage,
  decodeToolState,
  decodeChatMessage,
  decodeMarkerState,
  encodeHandshake,
  encodeInput,
  encodeLoadoutRequest,
  encodeMedicalRequest,
  encodePlaceablesCommand,
  encodeBeaconRequest,
  encodeSpecialCommand,
  encodeReconCommand,
  encodeRespawnRequest,
  encodeSnapshotAck,
  encodeSquadRequest,
  encodeToolCommand,
  encodeVehicleCommand,
  encodeChatSend,
  MedicalAction,
  PlaceableAction,
  SpecialAction,
  ReconAction,
  encodeMarkerRequest,
  BeaconAction,
  MarkerAction,
  SnapshotAckFlags,
  SEAT_AUTO,
  RepairTargetStructure,
  RepairTargetVehicle,
  ToolActionRepair,
  ToolActionSelectVariant,
  VehicleAction,
  type AuthorityState,
  type BeaconState,
  type ChatMessage,
  type ClientInput,
  type DestructionState,
  type Event,
  type LoadoutState,
  type MarkerState,
  type MatchState,
  type MedicalState,
  type PlaceablesCommand,
  type PlaceablesState,
  type SpecialCommand,
  type SpecialState,
  type ReconCommand,
  type ReconState,
  type Snapshot,
  type SquadState,
  type ToolCommand,
  type ToolState,
  type VehicleCommand,
  type VehiclesState,
  type VoiceFrame,
} from '../protocol';
import type { VoiceGatewayLink } from '../voice/transport';
import { getRPGConfig, rpgNumericId } from '../combat/engineer';
import {
  loadPlaceablesClientConfig,
  placeableDenyReasonLabel,
  placeableKindLabel,
} from '../placeables/config';
import { PlaceablesMirror } from '../placeables/mirror';
import { specialReasonLabel } from '../special/config';
import { reconReasonLabel } from '../recon/config';
import { CombatEffects, type CombatEffectsState } from '../combat/effects';
import {
  WeaponFeelController,
  type WeaponFeelConfigPatch,
  type WeaponFeelDebug,
} from '../combat/weapon-feel';
import {
  SoundEventRouter,
  createWindowAudioSink,
  type SoundEventRouterDebug,
} from '../audio/event-mapping';
import type { PlayOptions, Vec3Position } from '../audio/types';
import {
  defaultPrimaryWeapon,
  getWeaponById,
  getWeaponByNumericId,
  weaponAudioSlot,
  type WeaponConfig,
} from '../combat/weapons';
import { resolveServerEffectiveWeapon } from '../combat/effective-stats';
import type { PlayerLoadout } from '../classes/loadout';
import type { CollisionWorld, Vec3 } from './collision';
import { loadCollisionWorldForMap, loadDefaultCollisionWorld } from './default-world';
import { FIXED_DT, type MoveConfig, type PlayerMoveState } from './movement';
import { FixedStepAccumulator, LOGIC_STEP_MS, type FixedStepStats } from './fixed-step';
import { MovementPredictor } from './predictor';
import { EventFeed, type FeedEntry } from './event-feed';
import {
  findLocalVehicle,
  findNearVehicle,
  nextFreeSeat,
  summarizeLocalVehicle,
  vehicleTypeLabel,
  type LocalVehicleSummary,
  type NearVehicleSummary,
} from './vehicle-state';
import { InputController, type InputContext, type InputTickResult } from '../input/input-controller';
import { getGameSettings, type GameActionId } from '../input/settings';
import { applyLookDelta, clampPitch, computeLookSensitivity } from '../render/camera-feel';

export type GameSessionStatus = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';

export interface GameSessionDebug {
  status: GameSessionStatus;
  error: string | null;
  url: string;
  playerId: number;
  serverTick: number;
  lastProcessedSeq: number;
  nextSeq: number;
  pendingInputs: number;
  predictedPos: Vec3 | null;
  displayedPos: Vec3 | null;
  authoritativePos: Vec3 | null;
  predictedYaw: number;
  grounded: boolean;
  latencyMs: number;
  entities: number;
  corrections: number;
  lastCorrection: number;
  combat: CombatEffectsState;
  /** #154 客户端射击手感调试（可选，保持旧测试夹具兼容）。 */
  weaponFeel?: WeaponFeelDebug;
  match: MatchState | null;
  loadout?: LoadoutState | null;
  squad?: SquadState | null;
  squadDenied?: SquadDeniedInfo | null;
  beacons?: BeaconState | null;
  beaconDenied?: BeaconDeniedInfo | null;
  chatMessages?: ChatMessage[];
  chatRejected?: ChatRejectedInfo | null;
  markers?: MarkerState | null;
  markerRejected?: MarkerRejectedInfo | null;
  feed: FeedEntry[];
  audio?: SoundEventRouterDebug;
  roomId: string;
  /** 当前会话加载的地图/碰撞 id（旧服务端无 mapId 时回退本地默认图）。 */
  mapId?: string;
  /** 排队状态（满员房间排队时由服务器 HandshakeAck 给出）。 */
  queued?: boolean;
  queuePosition?: number;
  vehicles?: VehiclesState | null;
  localVehicle?: LocalVehicleSummary | null;
  nearVehicle?: NearVehicleSummary | null;
  vehicleNotice?: string | null;
  tool?: ToolState | null;
  placeables?: PlaceablesState | null;
  placeableNotice?: string | null;
  placeableSelection?: string;
  placeableRepairingTargetId?: number | null;
  special?: SpecialState | null;
  specialNotice?: string | null;
  recon?: ReconState | null;
  reconNotice?: string | null;
  medical?: MedicalState | null;
  voiceFramesReceived?: number;
  /** #165 逻辑固定步长调度观测（补偿/丢弃统计）。 */
  scheduler?: FixedStepStats;
  input?: {
    pointerLocked: boolean;
    inputBlocked: boolean;
    buffered: GameActionId[];
    lastButtons: number;
    lastMoveX: number;
    lastMoveZ: number;
    lastActions: GameActionId[];
    restriction: { code: string; label: string } | null;
  };
}

const placeablesClientConfig = loadPlaceablesClientConfig();

export interface SquadDeniedInfo {
  reason: string;
  action: number;
  tick: number;
}

export interface BeaconDeniedInfo {
  reason: string;
  action: number;
  tick: number;
}

export interface ChatRejectedInfo {
  reason: string;
  channel: number;
  tick: number;
}

export interface MarkerRejectedInfo {
  reason: string;
  action: number;
  markerType: number;
  tick: number;
}

export interface VirtualInput {
  moveX: number;
  moveZ: number;
  yaw: number;
  pitch: number;
  buttons: number;
}

export interface GameSessionOptions {
  token: string;
  url?: string;
  world?: CollisionWorld;
  config?: MoveConfig;
  clientVersion?: string;
  attachKeyboard?: boolean;
  effects?: CombatEffects;
  roomId?: string;
  audioRouter?: SoundEventRouter;
  loadout?: PlayerLoadout;
}

function sendableBytes(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  return copy.buffer;
}

export function defaultGameUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:8081/ws';
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${window.location.host}/ws`;
}

/**
 * Browser WebSocket client for the authoritative gateway. Handles handshake,
 * heartbeat pong, 60Hz input submission, local prediction and authority
 * reconciliation, plus snapshot/event decoding for debug/rendering.
 */
export class GameSession {
  world: CollisionWorld;
  predictor: MovementPredictor;
  readonly combat: CombatEffects;
  readonly feed = new EventFeed(8);
  readonly audioRouter: SoundEventRouter;
  readonly url: string;

  private readonly token: string;
  private readonly clientVersion: string;
  private roomId: string;
  private roomMapId = '';
  private queued = false;
  private queuePosition = 0;
  private inputBlocked = false;
  private deferredFrames: Uint8Array[] | null = null;
  private readonly attachKeyboardEnabled: boolean;
  private ws: WebSocket | null = null;
  private status: GameSessionStatus = 'idle';
  private error: string | null = null;
  private seq = 0;
  private clientTick = 0;
  private lastAuthority: AuthorityState | null = null;
  private snapshot: Snapshot | null = null;
  private matchState: MatchState | null = null;
  private loadoutState: LoadoutState | null = null;
  private medicalState: MedicalState | null = null;
  private readonly initialLoadout: PlayerLoadout | null;
  private playerClasses = new Map<number, string>();
  private squadState: SquadState | null = null;
  private squadDenied: SquadDeniedInfo | null = null;
  private beaconState: BeaconState | null = null;
  private beaconDenied: BeaconDeniedInfo | null = null;
  private chatLog: ChatMessage[] = [];
  private chatRejected: ChatRejectedInfo | null = null;
  private markerState: MarkerState | null = null;
  private markerRejected: MarkerRejectedInfo | null = null;
  private snapshotHistory = new Map<number, Snapshot>();
  private sentAt = new Map<number, number>();
  private latencyMs = 0;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly fixedStep = new FixedStepAccumulator({
    stepMs: LOGIC_STEP_MS,
    maxCatchUpSteps: 4,
    maxElapsedMs: 250,
  });
  private readonly inputController: InputController;
  private lastInputButtons = 0;
  private lastInputMoveX = 0;
  private lastInputMoveZ = 0;
  private lastInputActions: GameActionId[] = [];
  private lastInputBuffered: GameActionId[] = [];
  private wasDead = false;
  private wasDowned = false;
  private combatInitialized = false;
  private input: VirtualInput = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 };
  private virtualInput: Partial<VirtualInput> = {};
  private pointerLocked = false;
  private pointerLockClickPending = false;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((err: Error) => void) | null = null;
  private keyboardAttached = false;
  private debugInstalled = false;
  private snapshotListeners = new Set<(snapshot: Snapshot) => void>();
  private vehiclesState: VehiclesState | null = null;
  private vehicleListeners = new Set<(state: VehiclesState) => void>();
  private vehicleNotice: string | null = null;
  private toolState: ToolState | null = null;
  private destructionKeyframe: DestructionState | null = null;
  private destructionStateListeners = new Set<(state: DestructionState) => void>();
  private destructionEventListeners = new Set<(ev: Event) => void>();
  private placeablesKeyframe: PlaceablesState | null = null;
  private readonly placeablesMirror = new PlaceablesMirror();
  private placeablesListeners = new Set<(state: PlaceablesState) => void>();
  private placeableEventListeners = new Set<(ev: Event) => void>();
  private placeableNotice: string | null = null;
  private placeableSelection = 'c4';
  private placeableSelectionUserSet = false;
  private placeableRepairTargetId: number | null = null;
  private specialState: SpecialState | null = null;
  private specialNotice: string | null = null;
  private specialStateListeners = new Set<(state: SpecialState) => void>();
  private specialEventListeners = new Set<(ev: Event) => void>();
  private reconState: ReconState | null = null;
  private reconNotice: string | null = null;
  private reconStateListeners = new Set<(state: ReconState) => void>();
  private reconEventListeners = new Set<(ev: Event) => void>();
  private entityPositions = new Map<number, Vec3Position>();
  private voiceListeners = new Set<(frame: VoiceFrame, kind: 'ws-fallback') => void>();
  private playerIdListeners = new Set<(playerId: number) => void>();
  private lastNotifiedPlayerId = 0;
  private voiceFramesReceived = 0;
  private suppressServerSound = false;
  private wasGrounded = true;
  private stepAccum = 0;
  private lastAudioListenerKey = '';
  private lastAudioFeedbackKey = '';
  private lastAiming = false;
  private ticketWarningLatched = false;
  private matchStartedForAudio = false;
  private matchMinuteAnnounced = false;
  private matchCountdownSecond = -1;
  private respawnCountdownSecond = -1;
  private lastLocalKills = 0;
  private readonly activeAudioLoops = new Map<string, string>();
  private readonly remoteStepState = new Map<number, { x: number; y: number; z: number; accum: number }>();
  private lastLocalVehicleSpeed: { vehicleId: number; speed: number } | null = null;
  private readonly weaponFeel = new WeaponFeelController();

  constructor(options: GameSessionOptions) {
    this.token = options.token;
    this.url = options.url ?? defaultGameUrl();
    this.world = options.world ?? loadDefaultCollisionWorld();
    this.predictor = new MovementPredictor(this.world, { config: options.config });
    this.clientVersion = options.clientVersion ?? 'battlebit-client-t8';
    this.roomId = options.roomId ?? '';
    this.initialLoadout = options.loadout ?? null;
    this.attachKeyboardEnabled = options.attachKeyboard ?? true;
    this.inputController = new InputController(getGameSettings().bindings);
    this.audioRouter =
      options.audioRouter ??
      new SoundEventRouter({
        sink: createWindowAudioSink(),
      });
    this.combat =
      options.effects ??
      new CombatEffects({
        sound: (slotId, opts) => {
          if (this.suppressServerSound) return;
          this.audioRouter.triggerSlot(slotId, opts);
        },
        weaponAudioSlot: (numericId) =>
          numericId === rpgNumericId()
            ? 'weapon_fire_sniper'
            : this.resolveWeaponByNumericId(numericId)?.audioSlot ?? weaponAudioSlot(numericId),
      });
  }

  /** Server-confirmed effective weapon config for a numeric id (falls back to base). */
  resolveWeaponByNumericId(numericId: number): WeaponConfig | undefined {
    const base = getWeaponByNumericId(numericId);
    if (!base) return undefined;
    return resolveServerEffectiveWeapon(this.loadoutState, base);
  }

  /** Server-confirmed effective config for the currently active weapon. */
  getActiveWeaponConfig(): WeaponConfig {
    const hudId = this.combat.getState().hud.weaponNumericId;
    if (hudId !== 0) {
      const resolved = this.resolveWeaponByNumericId(hudId);
      if (resolved) return resolved;
    }
    const primary = this.loadoutState?.primary
      ? getWeaponById(this.loadoutState.primary)
      : undefined;
    const base = primary ?? defaultPrimaryWeapon();
    return resolveServerEffectiveWeapon(this.loadoutState, base);
  }

  /**
   * Server-authoritative local weapon visual state for the first-person
   * animation baseline (reload/switch flags + durations + local fire count).
   * Reload/switch flags come from HUD snapshot/events; only presentation uses them.
   */
  getLocalWeaponAnimationState(): {
    reloading: boolean;
    switching: boolean;
    fireCount: number;
    weaponNumericId: number;
    reloadDuration: number;
    switchDuration: number;
  } {
    const hud = this.combat.getState().hud;
    const weapon = this.getActiveWeaponConfig();
    return {
      reloading: Boolean(hud.reloading),
      switching: Boolean(hud.switching),
      fireCount: this.combat.getFireCount(),
      weaponNumericId: hud.weaponNumericId,
      reloadDuration: weapon?.reloadTime && weapon.reloadTime > 0 ? weapon.reloadTime : 2.4,
      switchDuration: weapon?.switchTime && weapon.switchTime > 0 ? weapon.switchTime : 0.35,
    };
  }

  /** #154 客户端射击手感调试（后坐/散布/准星/开火节奏）。 */
  getWeaponFeelDebug(): WeaponFeelDebug {
    return this.weaponFeel.getDebug();
  }

  setWeaponFeelConfig(patch: WeaponFeelConfigPatch): WeaponFeelDebug {
    this.weaponFeel.setConfig(patch);
    return this.weaponFeel.getDebug();
  }

  /** First-person weapon id for the applied weapon (authority-first). */
  getLocalWeaponId(): string | null {
    const hudId = this.combat.getState().hud.weaponNumericId;
    if (hudId !== 0) {
      const base = getWeaponByNumericId(hudId);
      if (base) return base.id;
    }
    if (this.loadoutState?.primary && getWeaponById(this.loadoutState.primary)) {
      return this.loadoutState.primary;
    }
    return null;
  }

  /** Authoritative room map id reported by the gateway handshake. */
  getRoomMapId(): string {
    return this.roomMapId || this.world.package.mapId || '';
  }

  /** Loaded collision/render map id for this session. */
  getMapId(): string {
    return this.world.package.mapId ?? this.getRoomMapId();
  }

  /** Local authoritative player id once known (0 before first authority state). */
  getPlayerId(): number {
    return this.combat.getLocalPlayerId() || this.predictor.playerId || 0;
  }

  onPlayerIdChange(listener: (playerId: number) => void): () => void {
    this.playerIdListeners.add(listener);
    return () => this.playerIdListeners.delete(listener);
  }

  private notifyPlayerId(): void {
    const id = this.getPlayerId();
    if (id <= 0 || id === this.lastNotifiedPlayerId) return;
    this.lastNotifiedPlayerId = id;
    for (const listener of Array.from(this.playerIdListeners)) {
      try {
        listener(id);
      } catch {
        // Listener errors must not break the network loop.
      }
    }
  }

  /** Send one voice frame over the live gateway WS fallback connection. */
  sendVoiceFrame(frame: VoiceFrame): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(sendableBytes(encodeVoiceWsMessage(frame)));
      return true;
    } catch {
      return false;
    }
  }

  onVoiceFrame(listener: (frame: VoiceFrame, kind: 'ws-fallback') => void): () => void {
    this.voiceListeners.add(listener);
    return () => this.voiceListeners.delete(listener);
  }

  /** Build a VoiceTransport link over this real gateway session. */
  createVoiceGatewayLink(): VoiceGatewayLink {
    return {
      sendFrameBytes: (data: Uint8Array): boolean => {
        if (!this.ws || this.ws.readyState !== 1) return false;
        try {
          this.ws.send(sendableBytes(data));
          return true;
        } catch {
          return false;
        }
      },
      onVoiceFrame: (handler) =>
        this.onVoiceFrame((frame, kind) => {
          handler(frame, kind);
        }),
      isOpen: () => !!this.ws && this.ws.readyState === 1,
      kind: () => 'ws-fallback',
    };
  }

  connect(): Promise<void> {
    if (typeof WebSocket === 'undefined') {
      return Promise.reject(new Error('WebSocket is not available in this environment'));
    }
    if (this.status === 'connecting' || this.status === 'connected') {
      return Promise.resolve();
    }
    this.status = 'connecting';
    this.error = null;
    this.matchState = null;
    this.medicalState = null;
    this.squadState = null;
    this.squadDenied = null;
    this.beaconState = null;
    this.beaconDenied = null;
    this.chatLog = [];
    this.chatRejected = null;
    this.markerState = null;
    this.markerRejected = null;
    this.feed.reset();
    this.vehiclesState = null;
    this.vehicleNotice = null;
    this.toolState = null;
    this.placeablesKeyframe = null;
    this.placeablesMirror.reset();
    this.placeableNotice = null;
    this.placeableRepairTargetId = null;
    this.specialState = null;
    this.specialNotice = null;
    this.reconState = null;
    this.reconNotice = null;
    this.queued = false;
    this.queuePosition = 0;
    this.stopAudioLoops();
    this.remoteStepState.clear();
    this.matchStartedForAudio = false;
    this.matchMinuteAnnounced = false;
    this.matchCountdownSecond = -1;
    this.respawnCountdownSecond = -1;
    this.ticketWarningLatched = false;
    this.lastLocalKills = this.combat.getState().hud.kills;
    this.lastLocalVehicleSpeed = null;
    return new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        this.status = 'error';
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      ws.onopen = () => {
        try {
          ws.send(
            sendableBytes(
              encodeHandshake({
                version: PROTOCOL_VERSION,
                accessToken: this.token,
                clientVersion: this.clientVersion,
                capabilities: 0,
                nonce: 0,
                roomId: this.roomId,
                classId: this.initialLoadout?.classId ?? '',
                primary: this.initialLoadout?.primary ?? '',
                secondary: this.initialLoadout?.secondary ?? '',
                gadget: this.initialLoadout?.gadget ?? '',
                armor: this.initialLoadout?.armor ?? '',
                attachments: this.initialLoadout?.attachments ?? '',
              }),
            ),
          );
        } catch (err) {
          this.fail(err instanceof Error ? err.message : String(err));
        }
      };
      ws.onmessage = (event: MessageEvent) => {
        if (typeof event.data === 'string') return;
        let data: Uint8Array;
        if (event.data instanceof ArrayBuffer) {
          data = new Uint8Array(event.data);
        } else if (ArrayBuffer.isView(event.data)) {
          data = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
        } else {
          return;
        }
        if (this.deferredFrames !== null && data.length > 0) {
          // Buffer frames while the authoritative map collision package loads.
          this.deferredFrames.push(data.slice());
          return;
        }
        try {
          this.handleFrame(data);
        } catch (err) {
          this.fail(err instanceof Error ? err.message : String(err));
        }
      };
      ws.onerror = () => {
        if (this.status !== 'connected') this.fail('websocket connection error');
      };
      ws.onclose = () => {
        if (this.status === 'connecting') {
          this.fail('websocket closed during handshake');
          return;
        }
        if (this.status === 'connected') {
          this.status = 'closed';
        }
        this.stopLoop();
        this.stopAudioLoops();
        this.cleanupKeyboard();
        this.removeDebugWindow();
      };
    });
  }

  disconnect(): void {
    this.stopLoop();
    this.stopAudioLoops();
    this.remoteStepState.clear();
    this.lastLocalVehicleSpeed = null;
    this.cleanupKeyboard();
    this.removeDebugWindow();
    if (this.ws) {
      try {
        this.ws.close(1000, 'client closed');
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
    if (this.status !== 'error') this.status = 'closed';
    if (this.connectReject) {
      const reject = this.connectReject;
      this.connectResolve = null;
      this.connectReject = null;
      reject(new Error('disconnected'));
    }
  }

  setVirtualInput(partial: Partial<VirtualInput>): void {
    this.virtualInput = { ...this.virtualInput, ...partial };
    this.input = { ...this.input, ...partial };
  }

  /** 弹窗/菜单/聊天等 UI 打开时冻结真实键鼠输入（不清除测试用虚拟输入）。 */
  setInputBlocked(blocked: boolean): void {
    this.inputBlocked = blocked;
    if (blocked) {
      this.inputController.clearAll();
      this.input = { ...this.input, moveX: 0, moveZ: 0, buttons: 0 };
    }
  }

  /** 当前指针锁与输入限制调试信息（供 HUD/测试/验收）。 */
  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  getInputRestrictions(): Array<{ code: string; label: string }> {
    const restrictions: Array<{ code: string; label: string }> = [];
    const hud = this.combat.getState().hud;
    const medical = this.medicalState;
    if (medical?.dead || hud.dead) {
      restrictions.push({ code: 'dead', label: '已阵亡：等待重生' });
    } else if (medical?.downed || hud.downed) {
      restrictions.push({ code: 'downed', label: '倒地：无法移动/开火，可按 X 放弃或等待救援' });
    }
    if (medical?.draggedBy) {
      restrictions.push({ code: 'being-dragged', label: `正被玩家#${medical.draggedBy} 拖拽` });
    }
    if (medical?.draggingTargetId) {
      restrictions.push({ code: 'dragging', label: `拖拽玩家#${medical.draggingTargetId}：移动速度降低` });
    }
    if (medical?.action === 2 /* Reviving */) {
      restrictions.push({ code: 'reviving', label: '救起队友中：保持靠近目标' });
    }
    if (this.predictor.isGrappling) {
      restrictions.push({ code: 'grapple', label: '抓钩牵引中：移动由抓钩决定，可调整视角' });
    }
    if (this.specialState?.shieldActive) {
      restrictions.push({ code: 'shield', label: '防暴盾展开：武器收起，移动速度降低' });
    }
    return restrictions;
  }

  getFeed(): FeedEntry[] {
    return this.feed.getEntries();
  }

  /** 订阅解码后的完整合并快照（keyframe 或 delta 合并结果）。 */
  onSnapshot(listener: (snapshot: Snapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  /** 最近一次解码后的完整快照（无则为 null）。 */
  getLatestSnapshot(): Snapshot | null {
    return this.snapshot;
  }

  /** 订阅服务器下发的破坏全量关键帧（新加入/重连/周期/坍塌）。 */
  onDestructionState(listener: (state: DestructionState) => void): () => void {
    this.destructionStateListeners.add(listener);
    return () => {
      this.destructionStateListeners.delete(listener);
    };
  }

  /** 最近一次收到的破坏关键帧（无则为 null）。 */
  getLatestDestructionState(): DestructionState | null {
    return this.destructionKeyframe;
  }

  /** 订阅破坏增量事件（PartDamaged/PartDestroyed/StructureCollapsed）。 */
  onDestructionEvent(listener: (ev: Event) => void): () => void {
    this.destructionEventListeners.add(listener);
    return () => {
      this.destructionEventListeners.delete(listener);
    };
  }

  /** 订阅放置物/工事全量关键帧（新加入/周期/变化强制）。 */
  onPlaceables(listener: (state: PlaceablesState) => void): () => void {
    this.placeablesListeners.add(listener);
    return () => {
      this.placeablesListeners.delete(listener);
    };
  }

  /** 最近一次同步后的放置物/工事完整状态（关键帧 + 可靠事件合并）。 */
  getLatestPlaceablesState(): PlaceablesState | null {
    if (!this.placeablesKeyframe && this.placeablesMirror.getSummary().total === 0) {
      return null;
    }
    return { tick: this.placeablesMirror.getTick(), placeables: this.placeablesMirror.getEntries() };
  }

  /** 订阅放置物/工事可靠事件。 */
  onPlaceableEvent(listener: (ev: Event) => void): () => void {
    this.placeableEventListeners.add(listener);
    return () => {
      this.placeableEventListeners.delete(listener);
    };
  }

  /** 发送放置物/工事命令（放置/引爆/开始修复/停止修复；服务器权威裁决）。 */
  requestPlaceablesCommand(cmd: PlaceablesCommand): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (cmd.action < PlaceableAction.Place || cmd.action > PlaceableAction.RepairStop) return false;
    try {
      this.ws.send(sendableBytes(encodePlaceablesCommand(cmd)));
      return true;
    } catch {
      return false;
    }
  }

  requestPlacePlaceable(kind: string): boolean {
    return this.requestPlaceablesCommand({ action: PlaceableAction.Place, kind, targetId: 0 });
  }

  requestDetonateC4(targetId = 0): boolean {
    return this.requestPlaceablesCommand({ action: PlaceableAction.Detonate, kind: 'c4', targetId });
  }

  requestRepairStart(targetId = 0): boolean {
    this.placeableRepairTargetId = targetId;
    return this.requestPlaceablesCommand({ action: PlaceableAction.RepairStart, kind: '', targetId });
  }

  requestRepairStop(): boolean {
    this.placeableRepairTargetId = null;
    return this.requestPlaceablesCommand({ action: PlaceableAction.RepairStop, kind: '', targetId: 0 });
  }

  setPlaceableSelection(kind: string): void {
    this.placeableSelection = kind;
    this.placeableSelectionUserSet = true;
  }

  getPlaceableSelection(): string {
    return this.placeableSelection;
  }

  /** Subscribe to T25 special equipment personalized state. */
  onSpecialState(listener: (state: SpecialState) => void): () => void {
    this.specialStateListeners.add(listener);
    return () => {
      this.specialStateListeners.delete(listener);
    };
  }

  getSpecialState(): SpecialState | null {
    return this.specialState;
  }

  /** Subscribe to T25 reliable special equipment events. */
  onSpecialEvent(listener: (ev: Event) => void): () => void {
    this.specialEventListeners.add(listener);
    return () => {
      this.specialEventListeners.delete(listener);
    };
  }

  requestSpecialCommand(cmd: SpecialCommand): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (cmd.action < SpecialAction.ShieldSet || cmd.action > SpecialAction.AmmoKitPlace) return false;
    try {
      this.ws.send(sendableBytes(encodeSpecialCommand(cmd)));
      return true;
    } catch {
      return false;
    }
  }

  setShieldActive(active: boolean): boolean {
    return this.requestSpecialCommand({ action: SpecialAction.ShieldSet, active, variant: '', targetId: 0 });
  }

  swingMeleeTool(variant = ''): boolean {
    return this.requestSpecialCommand({ action: SpecialAction.MeleeSwing, variant, active: false, targetId: 0 });
  }

  fireGrapple(): boolean {
    return this.requestSpecialCommand({ action: SpecialAction.GrappleFire, variant: '', active: false, targetId: 0 });
  }

  releaseGrapple(): boolean {
    return this.requestSpecialCommand({ action: SpecialAction.GrappleRelease, variant: '', active: false, targetId: 0 });
  }

  placeAmmoKit(kind = ''): boolean {
    return this.requestSpecialCommand({ action: SpecialAction.AmmoKitPlace, variant: kind, active: false, targetId: 0 });
  }

  /** Subscribe to T26 Recon personalized state. */
  onReconState(listener: (state: ReconState) => void): () => void {
    this.reconStateListeners.add(listener);
    return () => { this.reconStateListeners.delete(listener); };
  }

  getReconState(): ReconState | null {
    return this.reconState;
  }

  /** Subscribe to T26 recon events (drone lifecycle/scan/detonation). */
  onReconEvent(listener: (ev: Event) => void): () => void {
    this.reconEventListeners.add(listener);
    return () => { this.reconEventListeners.delete(listener); };
  }

  requestReconCommand(cmd: ReconCommand): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (cmd.action < ReconAction.Deploy || cmd.action > ReconAction.Recall) return false;
    try {
      this.ws.send(sendableBytes(encodeReconCommand(cmd)));
      return true;
    } catch {
      return false;
    }
  }

  deployDrone(): boolean {
    return this.requestReconCommand({ action: ReconAction.Deploy });
  }

  controlDrone(moveX = 0, moveZ = 0, vertical = 0, yaw?: number): boolean {
    const targetYaw = yaw ?? this.reconState?.droneYaw ?? this.getLocalPose()?.yaw ?? 0;
    return this.requestReconCommand({ action: ReconAction.Control, moveX, moveZ, vertical, yaw: targetYaw });
  }

  detonateDrone(): boolean {
    return this.requestReconCommand({ action: ReconAction.Detonate });
  }

  recallDrone(): boolean {
    return this.requestReconCommand({ action: ReconAction.Recall });
  }

  /** 最近一次服务器下发的 Conquest 状态（无则为 null）。 */
  getMatchState(): MatchState | null {
    return this.matchState;
  }

  /** 最近一次服务器下发的载具状态（无则为 null）。 */
  getVehiclesState(): VehiclesState | null {
    return this.vehiclesState;
  }

  /** 订阅载具状态帧（用于客户端插值渲染）。 */
  onVehicles(listener: (state: VehiclesState) => void): () => void {
    this.vehicleListeners.add(listener);
    return () => {
      this.vehicleListeners.delete(listener);
    };
  }

  /** 发送载具命令（进入/离开/切座）；服务器裁决并广播状态/事件。 */
  requestVehicleCommand(command: VehicleCommand): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (command.action > VehicleAction.GunReload) return false;
    try {
      this.ws.send(sendableBytes(encodeVehicleCommand(command)));
      return true;
    } catch {
      return false;
    }
  }

  /** Send an engineer tool command (variant selection / repair request). */
  sendToolCommand(command: ToolCommand): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(sendableBytes(encodeToolCommand(command)));
      return true;
    } catch {
      return false;
    }
  }

  selectRPGVariant(variant: string): boolean {
    return this.sendToolCommand({
      action: ToolActionSelectVariant,
      variant,
      targetId: 0,
      targetKind: 0,
      targetText: '',
    });
  }

  requestRepairVehicle(vehicleId: number): boolean {
    return this.sendToolCommand({
      action: ToolActionRepair,
      variant: '',
      targetId: vehicleId,
      targetKind: RepairTargetVehicle,
      targetText: '',
    });
  }

  requestRepairStructure(partId: string): boolean {
    return this.sendToolCommand({
      action: ToolActionRepair,
      variant: '',
      targetId: 0,
      targetKind: RepairTargetStructure,
      targetText: partId,
    });
  }

  /** Cycle to the next configured RPG variant. */
  cycleRPGVariant(): string | null {
    const order = getRPGConfig().variantOrder;
    if (order.length === 0) return null;
    const current =
      this.toolState?.variant || this.combat.getState().hud.rpgVariant || getRPGConfig().defaultVariant;
    const idx = Math.max(0, order.indexOf(current));
    const next = order[(idx + 1) % order.length];
    this.selectRPGVariant(next);
    return next;
  }

  requestVehicleEnter(vehicleId: number, seat: number = SEAT_AUTO): boolean {
    return this.requestVehicleCommand({ action: VehicleAction.Enter, vehicleId, seat });
  }

  requestVehicleExit(vehicleId = 0): boolean {
    return this.requestVehicleCommand({ action: VehicleAction.Exit, vehicleId, seat: 0 });
  }

  requestVehicleSwitchSeat(vehicleId: number, seat: number): boolean {
    return this.requestVehicleCommand({ action: VehicleAction.SwitchSeat, vehicleId, seat });
  }

  /** Explicit reliable M134 fire request (server validates seat/ammo/heat/cooldown). */
  requestVehicleGunFire(vehicleId = 0, seat = 0): boolean {
    return this.requestVehicleCommand({ action: VehicleAction.GunFire, vehicleId, seat });
  }

  /** Explicit reliable M134 reload request. */
  requestVehicleGunReload(vehicleId = 0, seat = 0): boolean {
    return this.requestVehicleCommand({ action: VehicleAction.GunReload, vehicleId, seat });
  }

  /** Local vehicle horn feedback (rebindable vehicleHorn action / HUD button). */
  triggerVehicleHorn(): boolean {
    const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
    const found = findLocalVehicle(this.vehiclesState, localId);
    if (!found || !found.vehicle.alive) return false;
    if (this.medicalState?.dead || this.combat.getState().hud.dead) return false;
    const v = found.vehicle;
    const results = this.audioRouter.handleLocalAction('vehicle_horn', {
      position: { x: v.posX, y: v.posY, z: v.posZ },
    });
    return results.some(Boolean);
  }

  /** Enter the nearest alive vehicle within interaction range (E / prompt). */
  requestEnterNearestVehicle(): boolean {
    const playerId = this.predictor.playerId;
    if (findLocalVehicle(this.vehiclesState, playerId)) return false;
    const disp = this.predictor.hasAuthority ? this.predictor.getDisplayState() : null;
    const pos = disp?.pos ?? this.lastAuthority?.pos ?? null;
    const near = findNearVehicle(this.vehiclesState, pos, playerId);
    if (!near) return false;
    return this.requestVehicleEnter(near.vehicleId, SEAT_AUTO);
  }

  /** Cycle to the next free seat in the current vehicle (Q). */
  requestCycleSeat(): boolean {
    const playerId = this.predictor.playerId;
    const found = findLocalVehicle(this.vehiclesState, playerId);
    if (!found) return false;
    const target = nextFreeSeat(found.vehicle, found.seat);
    if (target === null) return false;
    return this.requestVehicleSwitchSeat(found.vehicle.id, target);
  }

  /** Switch to a specific seat (digits 1..8). */
  requestSeat(seat: number): boolean {
    const playerId = this.predictor.playerId;
    const found = findLocalVehicle(this.vehiclesState, playerId);
    if (!found) return false;
    if (seat < 0 || seat >= (found.vehicle.seatCount || 0)) {
      return false;
    }
    if (seat === found.seat) return false;
    return this.requestVehicleSwitchSeat(found.vehicle.id, seat);
  }

  /** 最近一次服务器下发的个性化配装状态（无则为 null）。 */
  getLoadoutState(): LoadoutState | null {
    return this.loadoutState;
  }

  /** 按玩家 id 查询已知兵种（来自 LoadoutState/PlayerLoadoutChanged 事件）。 */
  getPlayerClass(playerId: number): string | undefined {
    return this.playerClasses.get(playerId);
  }

  /** 发送重生请求（服务器裁决冷却/出生点锁定；拒绝通过事件/状态返回）。 */
  requestRespawn(spawnId: string): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(sendableBytes(encodeRespawnRequest({ spawnId })));
      return true;
    } catch {
      return false;
    }
  }

  /** 发送兵种/配装选择请求（非法组合由服务器拒绝并返回 LoadoutState）。 */
  sendLoadout(loadout: PlayerLoadout): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(
        sendableBytes(
          encodeLoadoutRequest({
            classId: loadout.classId,
            primary: loadout.primary,
            secondary: loadout.secondary,
            gadget: loadout.gadget,
            armor: loadout.armor,
            attachments: loadout.attachments ?? '',
          }),
        ),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** 最近一次服务器下发的医疗/倒地状态（无则为 null）。 */
  getMedicalState(): MedicalState | null {
    return this.medicalState;
  }

  /** 本地玩家生死状态（用于相机硬切/输入限制；服务器权威）。 */
  getLocalLifeState(): { dead: boolean; downed: boolean } {
    const hud = this.combat.getState().hud;
    return {
      dead: Boolean(this.medicalState?.dead || hud.dead),
      downed: Boolean(this.medicalState?.downed || hud.downed),
    };
  }

  /** 发送医疗/倒地/拖拽/救起/医疗包操作请求（服务器权威裁决）。 */
  sendMedicalRequest(action: number, targetId = 0): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(sendableBytes(encodeMedicalRequest({ action, targetId })));
      return true;
    } catch {
      return false;
    }
  }

  /** 最近一次服务器下发的小队状态（无则为 null）。 */
  getSquadState(): SquadState | null {
    return this.squadState;
  }

  /** 发送小队操作（创建/加入/自动加入/离开；服务器权威裁决）。 */
  sendSquadRequest(action: number, squadId = ''): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.squadDenied = null;
      this.ws.send(sendableBytes(encodeSquadRequest({ action, squadId })));
      return true;
    } catch {
      return false;
    }
  }

  /** 最近一次服务器下发的小队信标状态（所有队伍可见，冷却按个人/小队个性化）。 */
  getBeaconState(): BeaconState | null {
    return this.beaconState;
  }

  /** 发送小队信标放置请求（仅队长可放置；服务器权威校验冷却/唯一性/位置）。 */
  sendBeaconRequest(action: number = BeaconAction.Place): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.beaconDenied = null;
      const pose = this.getLocalPose();
      const pos = pose?.pos ?? null;
      this.ws.send(
        sendableBytes(
          encodeBeaconRequest({
            action,
            hasPos: pos !== null,
            posX: pos?.x ?? 0,
            posY: pos?.y ?? 0,
            posZ: pos?.z ?? 0,
          }),
        ),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** 最近一次个性化世界标记状态（服务器按队伍/小队可见性裁剪）。 */
  getMarkerState(): MarkerState | null {
    return this.markerState;
  }

  /** 有界聊天历史（仅本次连接内存保留，最多 50 条）。 */
  getChatMessages(): ChatMessage[] {
    return this.chatLog.map((m) => ({ ...m }));
  }

  /** 发送文字聊天（服务端权威校验频道/长度/限流；拒绝通过 ChatRejected 事件返回）。 */
  sendChat(channel: number, text: string): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.chatRejected = null;
      this.ws.send(sendableBytes(encodeChatSend({ channel, text })));
      return true;
    } catch {
      return false;
    }
  }

  /** 发送通用标记请求（放置/删除；服务端权威校验位置/冷却/可见性）。 */
  sendMarkerRequest(req: {
    action: number;
    markerType?: number;
    scope?: number;
    posX?: number;
    posY?: number;
    posZ?: number;
    yaw?: number;
    markerId?: number;
  }): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.markerRejected = null;
      this.ws.send(
        sendableBytes(
          encodeMarkerRequest({
            action: req.action,
            markerType: req.markerType ?? 0,
            scope: req.scope ?? 0,
            posX: req.posX ?? 0,
            posY: req.posY ?? 0,
            posZ: req.posZ ?? 0,
            yaw: req.yaw ?? 0,
            markerId: req.markerId ?? 0,
          }),
        ),
      );
      return true;
    } catch {
      return false;
    }
  }

  /** 在当前朝向前方放置标记（本地预测位置 + 朝向推算目标点）。 */
  placeMarker(markerType: number, scope: number, distance = 12): boolean {
    const pose = this.getLocalPose();
    if (!pose) return false;
    const x = pose.pos.x - Math.sin(pose.yaw) * distance;
    const y = pose.pos.y;
    const z = pose.pos.z - Math.cos(pose.yaw) * distance;
    return this.sendMarkerRequest({
      action: MarkerAction.Place,
      markerType,
      scope,
      posX: x,
      posY: y,
      posZ: z,
      yaw: pose.yaw,
      markerId: 0,
    });
  }

  /** 删除自己拥有的标记。 */
  deleteMarker(markerId: number): boolean {
    return this.sendMarkerRequest({ action: MarkerAction.Delete, markerId });
  }

  /** 第一人称相机使用的本地玩家显示位姿（含预测平滑偏移）。 */
  private getLocalTeam(): number {
    const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
    if (!localId) return this.matchState?.team ?? 0;
    const self = this.snapshot?.entities.find((entity) => entity.id === localId);
    return self?.team ?? this.matchState?.team ?? 0;
  }

  /**
   * MatchState-driven UI audio (#168/#184): low-ticket warning with hysteresis,
   * match-start / one-minute announcements, final 5s countdown edges and
   * respawn countdown edges. All triggers are edge-based and throttled.
   */
  private onMatchStateForAudio(): void {
    if (!this.matchState) return;
    const ms = this.matchState;
    const team = this.getLocalTeam() || ms.team;
    if (team) {
      const tickets = team === 1 ? ms.blueTickets : ms.redTickets;
      if (tickets <= 50 && tickets > 0 && !this.ticketWarningLatched) {
        this.ticketWarningLatched = true;
        this.audioRouter.trigger('ui_ticket_warning', { priority: 9 });
      } else if (tickets > 60) {
        this.ticketWarningLatched = false;
      }
    }
    const running = ms.status === MatchStatus.Running;
    if (running && !this.matchStartedForAudio) {
      this.matchStartedForAudio = true;
      this.audioRouter.trigger('ui_announce', { priority: 8 });
    } else if (ms.status === MatchStatus.Finished) {
      this.matchStartedForAudio = false;
    }
    if (running && !this.matchMinuteAnnounced && ms.timeRemainingMs > 0 && ms.timeRemainingMs <= 60_000) {
      this.matchMinuteAnnounced = true;
      this.audioRouter.trigger('ui_announce', { volume: 0.85, priority: 8 });
    }
    if (running && ms.timeRemainingMs > 0 && ms.timeRemainingMs <= 5000) {
      const second = Math.ceil(ms.timeRemainingMs / 1000);
      if (second !== this.matchCountdownSecond) {
        this.matchCountdownSecond = second;
        this.audioRouter.trigger('ui_countdown', { volume: 0.85, priority: 8 });
      }
    } else if (running && ms.timeRemainingMs > 5000) {
      this.matchCountdownSecond = -1;
    }
    if (ms.dead && ms.respawnRemainingMs > 0 && ms.respawnRemainingMs <= 5000) {
      const second = Math.ceil(ms.respawnRemainingMs / 1000);
      if (second !== this.respawnCountdownSecond) {
        this.respawnCountdownSecond = second;
        this.audioRouter.trigger('ui_countdown', { volume: 0.75, priority: 8 });
      }
    } else if (!ms.dead || ms.respawnRemainingMs > 5000) {
      this.respawnCountdownSecond = -1;
    }
  }

  /** Start/update/stop named continuous loops (ambience + local vehicle engine). */
  private syncLoopSound(
    key: string,
    desired: boolean,
    options?: PlayOptions,
    signature = '',
  ): void {
    const current = this.activeAudioLoops.get(key);
    if (!desired) {
      if (current !== undefined) {
        this.audioRouter.stopLoop(key);
        this.activeAudioLoops.delete(key);
      }
      return;
    }
    if (current === signature) return;
    const ok = this.audioRouter.setLoop(key, options);
    if (ok) this.activeAudioLoops.set(key, signature);
    else this.activeAudioLoops.delete(key);
  }

  private stopAudioLoops(): void {
    for (const key of ['ambience_wind', 'ambience_battlefield', 'vehicle_engine', 'vehicle_engine_heli']) {
      this.audioRouter.stopLoop(key);
    }
    this.activeAudioLoops.clear();
  }

  private syncAudioLoops(): void {
    const connected = this.status === 'connected';
    this.syncLoopSound(
      'ambience_wind',
      connected,
      { volume: 0.55, priority: 2 },
      'ambience',
    );
    this.syncLoopSound(
      'ambience_battlefield',
      connected,
      { volume: 0.5, priority: 2 },
      'battlefield',
    );
    const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
    const found = findLocalVehicle(this.vehiclesState, localId);
    const dead = Boolean(this.medicalState?.dead || this.combat.getState().hud.dead);
    if (!connected || !found || !found.vehicle.alive || dead) {
      this.syncLoopSound('vehicle_engine', false);
      this.syncLoopSound('vehicle_engine_heli', false);
      return;
    }
    const v = found.vehicle;
    const heli = v.type === 'helicopter';
    const key = heli ? 'vehicle_engine_heli' : 'vehicle_engine';
    const other = heli ? 'vehicle_engine' : 'vehicle_engine_heli';
    this.syncLoopSound(other, false);
    const speed = Math.hypot(v.speed, heli ? v.verticalSpeed ?? 0 : 0);
    const norm = Math.min(1, Math.max(0, speed / (heli ? 18 : 14)));
    const volume = Math.round((0.4 + 0.6 * norm) * 20) / 20;
    const pos = { x: v.posX, y: v.posY, z: v.posZ };
    const signature = `${key}|${volume.toFixed(2)}|${pos.x.toFixed(1)}|${pos.y.toFixed(1)}|${pos.z.toFixed(1)}`;
    this.syncLoopSound(key, true, { position: pos, volume, priority: 5 }, signature);
  }

  /** Detect a hard stop/collision from authoritative vehicle speed drop (local ride). */
  private onVehiclesStateForAudio(state: VehiclesState): void {
    const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
    const found = findLocalVehicle(state, localId);
    if (!found || !found.vehicle.alive) {
      this.lastLocalVehicleSpeed = null;
      return;
    }
    const v = found.vehicle;
    const speed = Math.abs(v.speed);
    const prev = this.lastLocalVehicleSpeed;
    if (prev && prev.vehicleId === v.id && prev.speed > 4 && prev.speed - speed > 5.5) {
      this.audioRouter.trigger('vehicle_collision', {
        position: { x: v.posX, y: v.posY, z: v.posZ },
        volume: Math.min(1, 0.55 + (prev.speed - speed) / 20),
        priority: 6,
      });
    }
    this.lastLocalVehicleSpeed = { vehicleId: v.id, speed };
  }

  private emitRemoteMovementAudio(snap: Snapshot): void {
    const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
    if (!localId) return;
    const self = snap.entities.find((e) => e.id === localId);
    const listenerPos = self
      ? { x: self.pos.x, y: self.pos.y, z: self.pos.z }
      : this.getLocalPose()?.pos;
    if (!listenerPos) return;
    const candidates: Array<{
      sprinting: boolean;
      actorId: number;
      position: Vec3Position;
      volume: number;
      distance: number;
    }> = [];
    const live = new Set<number>();
    for (const e of snap.entities) {
      if (e.id === localId) continue;
      if ((e.flags & (AuthorityFlags.Dead | AuthorityFlags.Downed | AuthorityFlags.Riding)) !== 0) {
        continue;
      }
      const speed = Math.hypot(e.vel.x, e.vel.z);
      const prev = this.remoteStepState.get(e.id);
      if ((e.flags & AuthorityFlags.Grounded) === 0 || speed < 0.8) {
        if (prev) prev.accum = 0;
        continue;
      }
      live.add(e.id);
      const pos = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
      if (!prev) {
        this.remoteStepState.set(e.id, { ...pos, accum: 0 });
        continue;
      }
      const moved = Math.hypot(pos.x - prev.x, pos.y - prev.y, pos.z - prev.z);
      prev.x = pos.x;
      prev.y = pos.y;
      prev.z = pos.z;
      if (moved < 0.01 || moved > 25) {
        prev.accum = 0;
        continue;
      }
      prev.accum += moved;
      const sprinting = (e.flags & AuthorityFlags.Sprinting) !== 0 || speed > 5.8;
      const stride = sprinting ? 2.2 : 1.6;
      if (prev.accum < stride) continue;
      prev.accum = Math.min(prev.accum - stride, stride);
      const distance = Math.hypot(
        pos.x - listenerPos.x,
        pos.y - listenerPos.y,
        pos.z - listenerPos.z,
      );
      if (distance > 30) continue;
      candidates.push({
        sprinting,
        actorId: e.id,
        position: pos,
        volume: 0.65 + 0.35 * Math.max(0, 1 - distance / 60),
        distance,
      });
    }
    for (const id of [...this.remoteStepState.keys()]) {
      if (!live.has(id)) this.remoteStepState.delete(id);
    }
    // Bound remote footstep triggers per snapshot; router throttle also applies.
    candidates.sort((a, b) => a.distance - b.distance);
    for (const c of candidates.slice(0, 2)) {
      this.audioRouter.handleLocalAction(c.sprinting ? 'sprint' : 'footstep', {
        position: c.position,
        actorId: c.actorId,
        volume: c.volume,
      });
    }
  }

  /** Keep spatial listener and #153/#154 feedback intensity synced with the audio mixer. */
  private syncRuntimeAudio(settings: { reducedMotion: boolean; shakeIntensity: number; hitStopScale: number }): void {
    const api = (
      globalThis as unknown as {
        __battlebitAudio?: {
          setListener?: (position: { x: number; y: number; z: number }, yaw?: number) => void;
          setFeedbackIntensity?: (patch: {
            reducedMotion?: boolean;
            shakeIntensity?: number;
            hitStopScale?: number;
          }) => void;
        };
      }
    ).__battlebitAudio;
    if (!api) return;
    try {
      const pose = this.getLocalPose();
      if (pose) {
        const key = `${pose.pos.x.toFixed(1)}:${pose.pos.y.toFixed(1)}:${pose.pos.z.toFixed(1)}:${pose.yaw.toFixed(2)}`;
        if (key !== this.lastAudioListenerKey) {
          this.lastAudioListenerKey = key;
          api.setListener?.(pose.pos, pose.yaw);
        }
      }
      const feedbackKey = `${settings.reducedMotion ? 1 : 0}:${settings.shakeIntensity.toFixed(2)}:${settings.hitStopScale.toFixed(2)}`;
      if (feedbackKey !== this.lastAudioFeedbackKey) {
        this.lastAudioFeedbackKey = feedbackKey;
        api.setFeedbackIntensity?.({
          reducedMotion: settings.reducedMotion,
          shakeIntensity: settings.shakeIntensity,
          hitStopScale: settings.hitStopScale,
        });
      }
    } catch {
      // Runtime audio sync must never break input/network ticks.
    }
  }

  getLocalPose(): {
    pos: Vec3;
    yaw: number;
    pitch: number;
    aiming: boolean;
    sprinting: boolean;
    grounded: boolean;
    verticalSpeed: number;
    riding: boolean;
    grappling: boolean;
  } | null {
    if (!this.predictor.hasAuthority) return null;
    const disp = this.predictor.getDisplayState();
    return {
      pos: disp.pos,
      yaw: disp.yaw,
      pitch: disp.pitch,
      aiming:
        this.inputController.isHeld('aim') || (this.input.buttons & Button.ADS) !== 0,
      sprinting: disp.sprinting,
      grounded: disp.grounded,
      verticalSpeed: disp.vel.y,
      riding: this.predictor.isRiding,
      grappling: this.predictor.isGrappling,
    };
  }

  getDebug(): GameSessionDebug {
    const hasAuth = this.predictor.hasAuthority;
    const pred: PlayerMoveState | null = hasAuth ? this.predictor.getPredictedState() : null;
    const disp: PlayerMoveState | null = hasAuth ? this.predictor.getDisplayState() : null;
    return {
      status: this.status,
      error: this.error,
      url: this.url,
      playerId: this.predictor.playerId,
      serverTick: this.lastAuthority?.tick ?? 0,
      lastProcessedSeq: this.predictor.lastProcessedSeq,
      nextSeq: this.seq,
      pendingInputs: this.predictor.pendingCount(),
      predictedPos: pred ? { ...pred.pos } : null,
      displayedPos: disp ? { ...disp.pos } : null,
      authoritativePos: this.lastAuthority
        ? {
            x: this.lastAuthority.pos.x,
            y: this.lastAuthority.pos.y,
            z: this.lastAuthority.pos.z,
          }
        : null,
      predictedYaw: pred?.yaw ?? 0,
      grounded: pred?.grounded ?? true,
      latencyMs: Math.round(this.latencyMs),
      entities: this.snapshot?.entities.length ?? 0,
      corrections: this.predictor.correctionCount,
      lastCorrection: this.predictor.lastCorrection,
      combat: this.combat.getState(),
      scheduler: this.fixedStep.getStats(),
      weaponFeel: this.weaponFeel.getDebug(),
      match: this.matchState,
      loadout: this.loadoutState,
      medical: this.medicalState,
      squad: this.squadState,
      squadDenied: this.squadDenied,
      beacons: this.beaconState,
      beaconDenied: this.beaconDenied,
      chatMessages: this.getChatMessages(),
      chatRejected: this.chatRejected,
      markers: this.markerState,
      markerRejected: this.markerRejected,
      feed: this.feed.getEntries(),
      audio: this.audioRouter.getDebugState(),
      roomId: this.roomId,
      mapId: this.getMapId(),
      queued: this.queued,
      queuePosition: this.queuePosition,
      vehicles: this.vehiclesState,
      localVehicle: summarizeLocalVehicle(this.vehiclesState, this.predictor.playerId),
      nearVehicle: findNearVehicle(
        this.vehiclesState,
        disp ? disp.pos : this.lastAuthority?.pos ?? null,
        this.predictor.playerId,
      ),
      vehicleNotice: this.vehicleNotice,
      tool: this.toolState,
      placeables: this.getLatestPlaceablesState(),
      placeableNotice: this.placeableNotice,
      placeableSelection: this.placeableSelection,
      placeableRepairingTargetId: this.placeableRepairTargetId,
      special: this.specialState,
      specialNotice: this.specialNotice,
      recon: this.reconState,
      reconNotice: this.reconNotice,
      voiceFramesReceived: this.voiceFramesReceived,
      input: {
        pointerLocked: this.pointerLocked,
        inputBlocked: this.inputBlocked,
        buffered: [...this.lastInputBuffered],
        lastButtons: this.lastInputButtons,
        lastMoveX: this.lastInputMoveX,
        lastMoveZ: this.lastInputMoveZ,
        lastActions: [...this.lastInputActions],
        restriction: this.getInputRestrictions()[0] ?? null,
      },
    };
  }

  private async finishHandshake(mapId: string): Promise<void> {
    try {
      if (mapId && mapId !== this.world.package.mapId) {
        // Map switch/load: stop continuous loops and restart from fresh state.
        this.stopAudioLoops();
        this.remoteStepState.clear();
        const world = await loadCollisionWorldForMap(mapId);
        const config = this.predictor.config;
        this.world = world;
        this.predictor = new MovementPredictor(world, { config });
      }
    } catch (err) {
      this.deferredFrames = null;
      this.fail(err instanceof Error ? err.message : String(err));
      return;
    }
    if (this.status !== 'connecting') {
      this.deferredFrames = null;
      return;
    }
    this.queued = false;
    this.queuePosition = 0;
    this.status = 'connected';
    this.error = null;
    const buffered = this.deferredFrames ?? [];
    this.deferredFrames = null;
    for (const frame of buffered) {
      this.handleFrame(frame);
      if (this.status !== 'connected') return;
    }
    if (this.attachKeyboardEnabled) this.attachKeyboard();
    this.installDebugWindow();
    this.startLoop();
    if (this.connectResolve) {
      const resolve = this.connectResolve;
      this.connectResolve = null;
      this.connectReject = null;
      resolve();
    }
  }

  private handleFrame(data: Uint8Array): void {
    if (data.length === 0) {
      // Server heartbeat: respond with an empty pong frame.
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(new ArrayBuffer(0));
      }
      return;
    }
    switch (data[0]) {
      case MessageType.HandshakeAck: {
        const ack = decodeHandshakeAck(data);
        if (!ack.accepted) {
          this.fail(`handshake rejected: ${ack.errorCode} ${ack.message}`);
          return;
        }
        if (ack.roomId) this.roomId = ack.roomId;
        const mapId = ack.mapId ?? '';
        if (mapId) this.roomMapId = mapId;
        if (ack.queued) {
          // Full room: wait for EventRoomAssigned before loading the collision
          // world and finishing the handshake. Keep frames flowing so the
          // assignment event is not buffered behind the map load.
          this.queued = true;
          this.queuePosition = ack.queuePosition;
          this.deferredFrames = null;
          break;
        }
        this.queued = false;
        this.queuePosition = 0;
        // Hold subsequent frames until the room map's collision world is ready
        // so the first AuthorityState/Snapshot is reconciled against it.
        this.deferredFrames = [];
        void this.finishHandshake(mapId);
        break;
      }
      case MessageType.AuthorityState: {
        const auth = decodeAuthorityState(data);
        this.lastAuthority = auth;
        this.combat.setLocalPlayerId(auth.playerId);
        if (!this.combatInitialized) {
          this.combatInitialized = true;
          const primary = this.loadoutState?.primary
            ? getWeaponById(this.loadoutState.primary)
            : undefined;
          this.combat.initializeLocalWeapon(
            resolveServerEffectiveWeapon(this.loadoutState, primary ?? defaultPrimaryWeapon()),
          );
        }
        const hadAuthority = this.predictor.hasAuthority;
        this.predictor.applyAuthority(auth);
        if (!hadAuthority) {
          // Adopt the authoritative spawn orientation (server spawnYaw faces the
          // map center) before the first client input; otherwise the initial
          // input yaw=0 would instantly overwrite it and spawn looking -Z.
          this.input = { ...this.input, yaw: auth.yaw, pitch: auth.pitch };
        }
        this.notifyPlayerId();
        const t = this.sentAt.get(auth.lastProcessedSeq);
        if (t !== undefined) {
          this.latencyMs = Math.max(0, performance.now() - t);
          this.sentAt.delete(auth.lastProcessedSeq);
          for (const seq of this.sentAt.keys()) {
            if (seq <= auth.lastProcessedSeq) this.sentAt.delete(seq);
          }
        }
        // Wait for the first authority state before sending inputs so local
        // prediction starts from the authoritative spawn.
        break;
      }
      case MessageType.Snapshot: {
        this.handleSnapshotFrame(data);
        break;
      }
      case MessageType.MatchState: {
        this.matchState = decodeMatchState(data);
        this.onMatchStateForAudio();
        break;
      }
      case MessageType.VehiclesState: {
        const state = decodeVehiclesState(data);
        this.vehiclesState = state;
        this.onVehiclesStateForAudio(state);
        for (const listener of Array.from(this.vehicleListeners)) {
          try {
            listener(state);
          } catch {
            // 渲染订阅者异常不应中断网络循环。
          }
        }
        break;
      }
      case MessageType.LoadoutState: {
        const state = decodeLoadoutState(data);
        this.loadoutState = state;
        if (state.classId && state.playerId) {
          this.playerClasses.set(state.playerId, state.classId);
        }
        if (!this.placeableSelectionUserSet && state.classId) {
          this.placeableSelection = state.classId === 'support' ? 'sandbag' : 'c4';
        }
        break;
      }
      case MessageType.PlaceablesState: {
        const state = decodePlaceablesState(data);
        this.placeablesKeyframe = state;
        this.placeablesMirror.applyKeyframe(state);
        for (const listener of Array.from(this.placeablesListeners)) {
          try {
            listener(state);
          } catch {
            // 放置物订阅者异常不应中断网络循环。
          }
        }
        break;
      }
      case MessageType.SpecialState: {
        const state = decodeSpecialState(data);
        this.specialState = state;
        for (const listener of Array.from(this.specialStateListeners)) {
          try {
            listener(state);
          } catch {
            // 特殊装备状态订阅者异常不应中断网络循环。
          }
        }
        break;
      }
      case MessageType.ReconState: {
        const state = decodeReconState(data);
        this.reconState = state;
        for (const listener of Array.from(this.reconStateListeners)) {
          try {
            listener(state);
          } catch {
            // 侦察状态订阅者异常不应中断网络循环。
          }
        }
        break;
      }
      case MessageType.SquadState: {
        this.squadState = decodeSquadState(data);
        break;
      }
      case MessageType.MedicalState: {
        this.medicalState = decodeMedicalState(data);
        break;
      }
      case MessageType.BeaconState: {
        this.beaconState = decodeBeaconState(data);
        break;
      }
      case MessageType.ToolState: {
        const state = decodeToolState(data);
        this.toolState = state;
        this.combat.syncToolState(state);
        break;
      }
      case MessageType.ChatMessage: {
        const msg = decodeChatMessage(data);
        this.chatLog.push(msg);
        if (this.chatLog.length > 50) {
          this.chatLog = this.chatLog.slice(this.chatLog.length - 50);
        }
        const selfId = this.combat.getLocalPlayerId() || this.predictor.playerId;
        if (msg.senderId === selfId) this.chatRejected = null;
        break;
      }
      case MessageType.MarkerState: {
        this.markerState = decodeMarkerState(data);
        break;
      }
      case MessageType.Event: {
        const ev = decodeEvent(data);
        if (ev.kind === EventKind.RoomAssigned && this.queued) {
          this.queued = false;
          this.queuePosition = 0;
          if (ev.text) this.roomId = ev.text;
          this.deferredFrames = [];
          void this.finishHandshake(this.roomMapId);
        }
        if (ev.kind === EventKind.PlayerJoined && this.combat.getLocalPlayerId() === 0) {
          this.combat.setLocalPlayerId(ev.actorId);
          this.notifyPlayerId();
        }
        if (ev.kind === EventKind.PlayerLoadoutChanged && ev.actorId && ev.text) {
          this.playerClasses.set(ev.actorId, ev.text);
        }
        if (
          ev.kind === EventKind.PartDamaged ||
          ev.kind === EventKind.PartDestroyed ||
          ev.kind === EventKind.StructureCollapsed
        ) {
          for (const listener of Array.from(this.destructionEventListeners)) {
            try {
              listener(ev);
            } catch {
              // 破坏表现订阅者异常不应中断网络循环。
            }
          }
        }
        const localId = this.combat.getLocalPlayerId() || this.predictor.playerId;
        if (ev.kind >= EventKind.PlaceablePlaced && ev.kind <= EventKind.PlaceableDenied) {
          this.placeablesMirror.applyEvent(ev);
          this.applyPlaceableEventNotice(ev, localId);
          for (const listener of Array.from(this.placeableEventListeners)) {
            try {
              listener(ev);
            } catch {
              // 放置物表现订阅者异常不应中断网络循环。
            }
          }
        }
        if (ev.kind >= EventKind.ShieldState && ev.kind <= EventKind.SpecialDenied) {
          this.applySpecialEventNotice(ev, localId);
          for (const listener of Array.from(this.specialEventListeners)) {
            try {
              listener(ev);
            } catch {
              // 特殊装备表现订阅者异常不应中断网络循环。
            }
          }
        }
        if (ev.kind >= EventKind.DroneDeployed && ev.kind <= EventKind.DroneDenied) {
          this.applyReconEventNotice(ev, localId);
          for (const listener of Array.from(this.reconEventListeners)) {
            try {
              listener(ev);
            } catch {
              // 侦察表现订阅者异常不应中断网络循环。
            }
          }
        }
        if (ev.kind === EventKind.ChatRejected && ev.actorId === localId) {
          this.chatRejected = { reason: ev.text, channel: ev.param1, tick: ev.tick };
        } else if (ev.kind === EventKind.MarkerRejected && ev.actorId === localId) {
          this.markerRejected = { reason: ev.text, action: ev.param1, markerType: ev.param2, tick: ev.tick };
        }
        if (ev.kind === EventKind.BeaconDenied && ev.actorId === localId) {
          this.beaconDenied = { reason: ev.text, action: ev.param1, tick: ev.tick };
        } else if (ev.kind === EventKind.BeaconPlaced && ev.actorId === localId) {
          this.beaconDenied = null;
        }
        if (ev.kind === EventKind.SquadRequestDenied && ev.actorId === localId) {
          this.squadDenied = { reason: ev.text, action: ev.param1, tick: ev.tick };
        } else if (
          (ev.kind === EventKind.SquadJoined ||
            ev.kind === EventKind.SquadLeft ||
            ev.kind === EventKind.SquadLeaderChanged) &&
          ev.actorId === localId
        ) {
          this.squadDenied = null;
        }
        const localPosition = this.getLocalPose()?.pos;
        this.audioRouter.handleServerEvent(ev, {
          localPlayerId: this.combat.getLocalPlayerId(),
          localTeam: this.getLocalTeam(),
          localPosition,
          lookupPosition: (id) => this.entityPositions.get(id),
        });
        this.suppressServerSound = true;
        try {
          const localPoseForEvent = this.getLocalPose();
          this.combat.onServerEvent(ev, {
            attackerPosition: this.entityPositions.get(ev.actorId),
            localPosition: localPoseForEvent?.pos ?? this.lastAuthority?.pos,
            localYaw: localPoseForEvent?.yaw ?? this.input.yaw,
          });
        } finally {
          this.suppressServerSound = false;
        }
        this.feed.apply(ev, localId);
        this.applyVehicleEventNotice(ev);
        break;
      }
      case MessageType.Voice: {
        try {
          const frame = decodeVoiceFrame(data);
          this.voiceFramesReceived += 1;
          for (const listener of Array.from(this.voiceListeners)) {
            try {
              listener(frame, 'ws-fallback');
            } catch {
              // Subscriber errors should not break the gateway loop.
            }
          }
        } catch {
          // Ignore malformed voice frames.
        }
        break;
      }
      case MessageType.DestructionState: {
        const state = decodeDestructionState(data);
        this.destructionKeyframe = state;
        for (const listener of Array.from(this.destructionStateListeners)) {
          try {
            listener(state);
          } catch {
            // 破坏表现订阅者异常不应中断网络循环。
          }
        }
        break;
      }
      case MessageType.Error: {
        const em = decodeErrorMessage(data);
        this.fail(`server error ${em.code}: ${em.message}`);
        break;
      }
      default:
        break;
    }
  }

  private applyPlaceableEventNotice(ev: Event, localId: number): void {
    const isLocal = localId !== 0 && ev.actorId === localId;
    const label = placeableKindLabel(placeablesClientConfig, ev.text || '');
    switch (ev.kind) {
      case EventKind.PlaceablePlaced:
        if (isLocal) this.placeableNotice = `已放置 ${label}`;
        break;
      case EventKind.PlaceableDetonated:
        this.placeableNotice = ev.text === placeablesClientConfig.c4.id ? 'C4 已引爆' : `${label} 已爆炸`;
        break;
      case EventKind.PlaceableTriggered:
        this.placeableNotice = `${label} 触发！`;
        break;
      case EventKind.PlaceableDestroyed:
        this.placeableNotice = `${label} 被摧毁`;
        if (this.placeableRepairTargetId === ev.targetId) this.placeableRepairTargetId = null;
        break;
      case EventKind.PlaceableRepairStarted:
        if (isLocal) {
          this.placeableRepairTargetId = ev.targetId;
          this.placeableNotice = `开始修复 ${label}`;
        }
        break;
      case EventKind.PlaceableRepairProgress:
        if (isLocal) {
          this.placeableRepairTargetId = ev.targetId;
          this.placeableNotice = `修复中 ${ev.param1}/${ev.param2}`;
        }
        break;
      case EventKind.PlaceableRepairCompleted:
        if (isLocal) {
          this.placeableRepairTargetId = null;
          this.placeableNotice = `${label} 修复完成`;
        }
        break;
      case EventKind.PlaceableCleared:
        if (this.placeableRepairTargetId === ev.targetId) this.placeableRepairTargetId = null;
        if (isLocal) this.placeableNotice = `C4 已清除（${ev.text === 'owner_death' ? '阵亡' : ev.text}）`;
        break;
      case EventKind.PlaceableDenied:
        if (isLocal) {
          this.placeableNotice = `操作被拒绝：${placeableDenyReasonLabel(ev.text)}`;
          if (ev.param1 === PlaceableAction.RepairStart) this.placeableRepairTargetId = null;
        }
        break;
      default:
        break;
    }
  }

  private applySpecialEventNotice(ev: Event, localId: number): void {
    const isLocal = localId !== 0 && ev.actorId === localId;
    switch (ev.kind) {
      case EventKind.ShieldState:
        if (isLocal) this.specialNotice = ev.param1 ? '防暴盾已举起' : '防暴盾已收起';
        break;
      case EventKind.ShieldBlocked:
        if (localId !== 0 && ev.targetId === localId) this.specialNotice = '防暴盾格挡了正面伤害';
        break;
      case EventKind.MeleeSwing:
        if (isLocal) {
          this.specialNotice =
            ev.param1 === 0
              ? '挥空'
              : ev.param1 === 3
                ? '命中敌人'
                : ev.param1 === 1 || ev.param1 === 2
                  ? '破坏命中'
                  : '敲击地面';
        }
        break;
      case EventKind.GrappleFired:
        if (isLocal) this.specialNotice = `抓钩已固定（${ev.value.toFixed(1)}m）`;
        break;
      case EventKind.GrappleReleased:
        if (isLocal) this.specialNotice = `抓钩释放（${ev.text}）`;
        break;
      case EventKind.AmmoKitPlaced:
        if (isLocal || ev.actorId === localId) this.specialNotice = '已放置弹药包';
        break;
      case EventKind.AmmoKitResupplied:
        if (localId !== 0 && ev.targetId === localId) {
          this.specialNotice = `补给：弹药 +${ev.param1} · 投掷物 +${ev.param2} · 爆炸物 +${Math.round(ev.value)}`;
        }
        break;
      case EventKind.AmmoKitRemoved:
        if (ev.actorId === localId || this.specialState?.ammoKits.some((k) => k.id === ev.targetId)) {
          this.specialNotice = ev.text === 'owner_death' ? '弹药包已随阵亡清除' : '弹药包已移除';
        }
        break;
      case EventKind.SpecialDenied:
        if (isLocal) this.specialNotice = `操作被拒绝：${specialReasonLabel(ev.text)}`;
        break;
      default:
        break;
    }
  }

  private applyReconEventNotice(ev: Event, localId: number): void {
    const isLocal = localId !== 0 && ev.actorId === localId;
    switch (ev.kind) {
      case EventKind.DroneDeployed:
        if (isLocal) this.reconNotice = `无人机已部署（${ev.param1} HP）`;
        break;
      case EventKind.DroneDetected:
        if (isLocal) this.reconNotice = `无人机发现敌人 #${ev.targetId}（${ev.value.toFixed(1)}m）`;
        break;
      case EventKind.DroneDetonated:
        if (isLocal) this.reconNotice = '无人机已引爆';
        break;
      case EventKind.DroneRemoved:
        if (isLocal || this.reconState?.drones.some((d) => d.id === ev.targetId)) {
          const map: Record<string, string> = {
            expired: '无人机已到期', recalled: '无人机已召回', owner_death: '无人机随侦察兵失效',
            reset: '无人机已清理', disconnect: '无人机随断线移除', detonate: '无人机已引爆',
          };
          this.reconNotice = map[ev.text] ?? '无人机已移除';
        }
        break;
      case EventKind.DroneDenied:
        if (isLocal) this.reconNotice = `无人机操作被拒绝：${reconReasonLabel(ev.text)}`;
        break;
      default:
        break;
    }
  }

  private applyVehicleEventNotice(ev: ReturnType<typeof decodeEvent>): void {
    const localId = this.predictor.playerId;
    if (localId <= 0) return;
    switch (ev.kind) {
      case EventKind.VehicleEntered:
        if (ev.actorId === localId) {
          this.vehicleNotice = `已进入${vehicleTypeLabel(ev.text)} · 座位 ${ev.param1 + 1}`;
        }
        break;
      case EventKind.VehicleExited:
        if (ev.actorId === localId) {
          this.vehicleNotice =
            ev.text === 'destroyed' ? '载具被摧毁，已自动下车' : '已离开载具';
        }
        break;
      case EventKind.VehicleSeatChanged:
        if (ev.actorId === localId) {
          this.vehicleNotice = `已切换到座位 ${ev.param2 + 1}`;
        }
        break;
      case EventKind.VehicleDenied:
        if (ev.actorId === localId) {
          this.vehicleNotice = `载具操作被拒绝：${vehicleDenyReasonLabel(ev.text)}`;
        }
        break;
      case EventKind.VehicleDestroyed:
        this.vehicleNotice = '载具已被摧毁';
        break;
      case EventKind.VehicleGunReloadStarted:
        if (ev.actorId === localId) this.vehicleNotice = '机枪换弹中…';
        break;
      case EventKind.VehicleGunReloadFinished:
        if (ev.actorId === localId) this.vehicleNotice = '机枪换弹完成';
        break;
      default:
        break;
    }
  }

  private handleSnapshotFrame(data: Uint8Array): void {
    let header: { tick: number; baselineTick: number };
    try {
      header = decodeSnapshotHeader(data);
    } catch {
      return;
    }
    let snap: Snapshot;
    if (header.baselineTick === 0) {
      try {
        snap = decodeSnapshot(data);
      } catch {
        this.requestKeyframe();
        return;
      }
    } else {
      const base = this.snapshotHistory.get(header.baselineTick);
      if (!base) {
        this.requestKeyframe();
        return;
      }
      try {
        snap = decodeSnapshot(data, base);
      } catch {
        this.requestKeyframe();
        return;
      }
    }
    this.snapshot = snap;
    this.entityPositions = new Map(
      snap.entities.map((entity) => [entity.id, { x: entity.pos.x, y: entity.pos.y, z: entity.pos.z }]),
    );
    this.combat.syncSnapshot(snap);
    this.emitRemoteMovementAudio(snap);
    this.snapshotHistory.set(snap.tick, snap);
    while (this.snapshotHistory.size > 16) {
      const oldest = this.snapshotHistory.keys().next().value;
      if (oldest === undefined) break;
      this.snapshotHistory.delete(oldest);
    }
    this.sendSnapshotAck(snap.tick, 0);
    for (const listener of Array.from(this.snapshotListeners)) {
      try {
        listener(snap);
      } catch {
        // 渲染订阅者异常不应中断网络循环。
      }
    }
  }

  private requestKeyframe(): void {
    this.sendSnapshotAck(this.snapshot?.tick ?? 0, SnapshotAckFlags.KeyframeRequest);
  }

  private sendSnapshotAck(tick: number, flags: number): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(sendableBytes(encodeSnapshotAck({ tick, flags })));
    } catch {
      // The close handler will transition status.
    }
  }

  private fail(message: string): void {
    this.error = message;
    this.status = 'error';
    this.stopLoop();
    this.stopAudioLoops();
    this.cleanupKeyboard();
    if (this.connectReject) {
      const reject = this.connectReject;
      this.connectResolve = null;
      this.connectReject = null;
      reject(new Error(message));
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  private startLoop(): void {
    if (this.tickTimer !== null) return;
    const stepMs = LOGIC_STEP_MS;
    // 取整到 17ms 的定时器节拍；累加器按真实 60Hz 步长补偿（含卡顿追赶）。
    const timerMs = Math.ceil(stepMs);
    this.fixedStep.reset(Date.now());
    const runLogicStep = (): boolean => {
      if (!this.ws || this.ws.readyState !== 1) return false;
      // 固定 60Hz 逻辑步长推进输入缓冲时钟；渲染帧率不影响移动/视角/射速。
      this.inputController.advance(FIXED_DT);
      this.inputController.setBindings(getGameSettings().bindings);
      const ctx = this.buildInputContext();
      const result = this.inputController.tick(ctx);
      this.applyTickActions(result.actions);
      this.updateInputFromResult(result);
      this.lastInputButtons = this.input.buttons;
      this.lastInputMoveX = this.input.moveX;
      this.lastInputMoveZ = this.input.moveZ;
      this.lastInputActions = result.actions;
      this.lastInputBuffered = result.buffered;
      const nowDisabled = ctx.dead || ctx.downed;
      const wasDisabled = this.wasDead || this.wasDowned;
      if (nowDisabled !== wasDisabled) {
        // 倒地/阵亡与重生清空动作缓冲，避免延迟误触发。
        this.inputController.clearBuffers();
      }
      this.wasDead = ctx.dead;
      this.wasDowned = ctx.downed;
      this.predictor.update(FIXED_DT);
      if (this.predictor.hasAuthority) {
        this.emitMovementAudio();
        this.seq += 1;
        this.clientTick += 1;
        const input: ClientInput = {
          seq: this.seq,
          clientTick: this.clientTick,
          moveX: this.input.moveX,
          moveZ: this.input.moveZ,
          yaw: this.input.yaw,
          pitch: this.input.pitch,
          buttons: this.input.buttons,
        };
        const settings = getGameSettings();
        this.syncRuntimeAudio(settings);
        this.syncAudioLoops();
        const weapon = this.getActiveWeaponConfig();
        this.weaponFeel.setReducedMotion(settings.reducedMotion);
        this.weaponFeel.setWeapon(weapon);
        this.combat.applyFeedbackSettings({
          reducedMotion: settings.reducedMotion,
          hitStopScale: settings.hitStopScale,
        });
        const hudNow = this.combat.getState().hud;
        const firingHeld = (input.buttons & Button.Fire) !== 0;
        const firingAllowed =
          firingHeld &&
          !this.predictor.isRiding &&
          !this.specialState?.shieldActive &&
          !hudNow.dead &&
          !hudNow.downed &&
          !this.medicalState?.downed &&
          !this.medicalState?.dead &&
          !hudNow.reloading &&
          !hudNow.switching &&
          hudNow.ammo > 0;
        const predictedForFeel = this.predictor.getPredictedState?.() ?? null;
        const st = this.predictor.getDisplayState();
        const aimingNow =
          this.inputController.isHeld('aim') || (input.buttons & Button.ADS) !== 0;
        if (aimingNow && !this.lastAiming) {
          this.audioRouter.handleLocalAction('ads', {
            position: { x: st.pos.x, y: st.pos.y + 1.4, z: st.pos.z },
          });
        }
        this.lastAiming = aimingNow;
        if (
          firingHeld &&
          hudNow.ammo <= 0 &&
          !this.predictor.isRiding &&
          !this.specialState?.shieldActive &&
          !hudNow.dead &&
          !hudNow.downed &&
          !this.medicalState?.downed &&
          !this.medicalState?.dead &&
          !hudNow.reloading &&
          !hudNow.switching
        ) {
          this.audioRouter.handleLocalAction('dry_fire', {
            position: { x: st.pos.x, y: st.pos.y + 1.4, z: st.pos.z },
          });
        }
        const feelStep = this.weaponFeel.update(FIXED_DT, {
          firing: firingAllowed,
          aiming: aimingNow,
          speed: predictedForFeel
            ? Math.hypot(predictedForFeel.vel.x, predictedForFeel.vel.z)
            : Math.hypot(st.vel.x, st.vel.z),
          grounded: predictedForFeel?.grounded ?? st.grounded,
          sprinting: (input.buttons & Button.Sprint) !== 0 || st.sprinting,
          crouching: (input.buttons & Button.Crouch) !== 0,
          reloading: hudNow.reloading,
          switching: hudNow.switching,
        });
        const aimYaw = input.yaw + feelStep.aimOffsetYaw;
        const aimPitch = clampPitch(input.pitch + feelStep.aimOffsetPitch);
        const recoilInput: ClientInput = { ...input, yaw: aimYaw, pitch: aimPitch };
        if (feelStep.shots > 0) {
          const cp = Math.cos(aimPitch);
          const dir = {
            x: -Math.sin(aimYaw) * cp,
            y: Math.sin(aimPitch),
            z: -Math.cos(aimYaw) * cp,
          };
          const origin = { x: st.pos.x, y: st.pos.y + 1.4, z: st.pos.z };
          for (let i = 0; i < feelStep.shots; i += 1) {
            this.combat.onLocalFire(origin, dir, weapon);
          }
        }
        this.combat.setLocalTransform(st.pos, aimYaw);
        this.combat.setWeaponFeelState({
          spreadRad: feelStep.spreadRad,
          ads: aimingNow,
          bloomRad: feelStep.bloomRad,
          shotIndex: feelStep.shotIndex,
          aimOffsetPitch: feelStep.aimOffsetPitch,
          aimOffsetYaw: feelStep.aimOffsetYaw,
          cameraKickPitch: feelStep.cameraKickPitch,
          cameraKickYaw: feelStep.cameraKickYaw,
        });
        this.combat.update(FIXED_DT);
        const killsNow = this.combat.getState().hud.kills;
        if (killsNow > this.lastLocalKills) {
          this.lastLocalKills = killsNow;
          this.audioRouter.trigger('ui_score', { volume: 0.55, priority: 7 });
        }
        this.predictor.applyLocalInput(recoilInput);
        this.sentAt.set(input.seq, performance.now());
        if (this.sentAt.size > 240) {
          const oldest = this.sentAt.keys().next().value;
          if (oldest !== undefined) this.sentAt.delete(oldest);
        }
        try {
          this.ws.send(sendableBytes(encodeInput(recoilInput)));
        } catch {
          // The close handler will transition status.
        }
      }
      return true;
    };
    const loop = () => {
      this.tickTimer = null;
      if (!this.ws || this.ws.readyState !== 1) return;
      // #165：主线程卡顿后按真实时间补偿固定 60Hz 逻辑步（最多 4 步），
      // 逻辑/输入/网络发送不被渲染帧率阻塞；多余积压丢弃避免输入洪峰。
      const steps = this.fixedStep.advance(Date.now());
      for (let i = 0; i < steps; i += 1) {
        if (!runLogicStep()) break;
      }
      if (this.ws && this.ws.readyState === 1) {
        this.tickTimer = setTimeout(loop, timerMs);
      }
    };
    this.tickTimer = setTimeout(loop, timerMs);
  }

  /** #165 逻辑固定步长调度观测（补偿/丢弃统计，供调试/验收）。 */
  getSchedulerDebug(): FixedStepStats {
    return this.fixedStep.getStats();
  }

  private emitMovementAudio(): void {
    if (!this.predictor.hasAuthority) return;
    const st = this.predictor.getDisplayState();
    const pos = { x: st.pos.x, y: st.pos.y, z: st.pos.z };
    if (st.grounded && !this.wasGrounded) {
      this.audioRouter.handleLocalAction('land', { position: pos });
    } else if (!st.grounded && this.wasGrounded) {
      this.audioRouter.handleLocalAction('jump', { position: pos });
    }
    this.wasGrounded = st.grounded;
    const speed = Math.hypot(st.vel.x, st.vel.z);
    if (st.grounded && speed > 0.8) {
      this.stepAccum += FIXED_DT;
      const interval = st.sprinting ? 0.3 : 0.42;
      if (this.stepAccum >= interval) {
        this.stepAccum = 0;
        this.audioRouter.handleLocalAction(st.sprinting ? 'sprint' : 'footstep', { position: pos });
      }
    } else if (st.grounded) {
      this.stepAccum = 0;
    }
  }

  private stopLoop(): void {
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private buildInputContext(): InputContext {
    const hud = this.combat.getState().hud;
    const predicted = this.predictor.hasAuthority
      ? this.predictor.getPredictedState()
      : null;
    return {
      dead: Boolean(this.medicalState?.dead || hud.dead),
      downed: Boolean(this.medicalState?.downed || hud.downed),
      riding: this.predictor.isRiding,
      grounded: predicted?.grounded ?? true,
      reloading: Boolean(hud.reloading),
      switching: Boolean(hud.switching),
      grappling: this.predictor.isGrappling,
      shieldActive: Boolean(this.specialState?.shieldActive),
    };
  }

  private updateInputFromResult(result: InputTickResult): void {
    let moveX = result.moveX + (this.virtualInput.moveX ?? 0);
    let moveZ = result.moveZ + (this.virtualInput.moveZ ?? 0);
    moveX = Math.max(-1, Math.min(1, moveX));
    moveZ = Math.max(-1, Math.min(1, moveZ));
    let buttons = result.buttons | (this.virtualInput.buttons ?? 0);
    // 倒地/阵亡期间本地限制移动与战斗输入（服务器仍权威拒绝并审计）。
    const hud = this.combat.getState().hud;
    if (this.medicalState?.downed || this.medicalState?.dead || hud.dead || hud.downed) {
      moveX = 0;
      moveZ = 0;
      buttons = 0;
    }
    if (this.predictor.isGrappling) {
      // 抓钩牵引由服务器驱动位置，本地仅保留视角输入。
      moveX = 0;
      moveZ = 0;
      buttons &= ~Button.Sprint;
    }
    this.input = { ...this.input, moveX, moveZ, buttons };
  }

  private applyTickActions(actions: GameActionId[]): void {
    for (const action of actions) {
      const riding = this.predictor.isRiding;
      switch (action) {
        case 'interact':
          if (riding) this.requestVehicleExit();
          else this.requestEnterNearestVehicle();
          break;
        case 'gadget':
          this.sendMedicalRequest(MedicalAction.MedicKitUse, 0);
          if (!riding) this.requestPlacePlaceable(this.placeableSelection);
          break;
        case 'bandage':
          this.sendMedicalRequest(MedicalAction.BandageSelf, 0);
          break;
        case 'dragOrRepair':
          this.sendMedicalRequest(MedicalAction.DragToggle, 0);
          if (!riding) {
            if (this.placeableRepairTargetId !== null) this.requestRepairStop();
            else {
              this.placeableRepairTargetId = 0; // pending server target confirmation
              this.requestRepairStart(0);
            }
          }
          break;
        case 'medicKitPlace':
          this.sendMedicalRequest(MedicalAction.MedicKitPlace, 0);
          break;
        case 'giveUp':
          this.sendMedicalRequest(MedicalAction.GiveUp, 0);
          break;
        case 'beacon':
          this.sendBeaconRequest(BeaconAction.Place);
          break;
        case 'vehicleHorn':
          if (riding) this.triggerVehicleHorn();
          break;
        case 'detonate':
          if (!riding) this.requestDetonateC4();
          break;
        case 'switchWeapon':
          if (riding) this.requestCycleSeat();
          break;
        case 'weaponSlot1':
          if (riding) this.requestSeat(0);
          break;
        case 'weaponSlot2':
          if (riding) this.requestSeat(1);
          break;
        default:
          break;
      }
    }
  }

  private attachKeyboard(): void {
    if (this.keyboardAttached || typeof window === 'undefined') return;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('blur', this.onBlur);
    this.keyboardAttached = true;
  }

  private cleanupKeyboard(): void {
    if (!this.keyboardAttached || typeof window === 'undefined') return;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('blur', this.onBlur);
    this.keyboardAttached = false;
    this.pointerLocked = false;
    this.pointerLockClickPending = false;
    this.inputController.clearAll();
    this.input = { ...this.input, moveX: 0, moveZ: 0, buttons: 0 };
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (this.inputBlocked) return;
    if (isEditableTarget(event.target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const settings = getGameSettings();
    this.inputController.setBindings(settings.bindings);
    const handled = this.inputController.keyDown(event.code, event.repeat);
    // 保留既有 RPG 弹种切换（V）快捷行为，与语音 PTT 默认键共用。
    if (
      !handled &&
      event.code === 'KeyV' &&
      !event.repeat &&
      !this.predictor.isRiding
    ) {
      this.cycleRPGVariant();
    }
    // 保留既有 3–8 号座位数字键直选（1/2 号位走可重绑定动作）。
    if (
      !handled &&
      !event.repeat &&
      this.predictor.isRiding &&
      /^Digit[3-8]$/.test(event.code)
    ) {
      this.requestSeat(Number(event.code.slice(5)) - 1);
    }
    if (handled && (event.code === 'Space' || event.code.startsWith('Arrow'))) {
      event.preventDefault();
    }
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.inputController.setBindings(getGameSettings().bindings);
    this.inputController.keyUp(event.code);
  };

  private onMouseDown = (event: MouseEvent): void => {
    if (this.inputBlocked) return;
    if (isEditableTarget(event.target)) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest?.(
        '.panel, button, a, label, .ui-modal, .settings-modal, .game-menu, [data-ui-interactive]',
      )
    ) {
      return;
    }
    // 第一下左键点击画布只负责获取 Pointer Lock（不误射一枪）；
    // 锁定成功后后续点击/按住立即开火，避免“点画面先浪费一发”。
    // 若浏览器拒绝 Pointer Lock，第二次点击回退为正常开火，不吞输入。
    if (
      event.button === 0 &&
      target instanceof HTMLCanvasElement &&
      typeof target.requestPointerLock === 'function' &&
      typeof document !== 'undefined' &&
      document.pointerLockElement !== target
    ) {
      const firstAttempt = !this.pointerLockClickPending;
      this.pointerLockClickPending = true;
      try {
        target.requestPointerLock();
      } catch {
        // Pointer lock is optional (headless/embedded browsers may reject it).
      }
      if (firstAttempt) return;
      this.pointerLockClickPending = false;
    }
    this.inputController.setBindings(getGameSettings().bindings);
    this.inputController.mouseDown(event.button);
  };

  private onMouseMove = (event: MouseEvent): void => {
    if (this.inputBlocked || !this.pointerLocked) return;
    if (isEditableTarget(event.target)) return;
    const settings = getGameSettings();
    const aiming =
      this.inputController.isHeld('aim') || (this.input.buttons & Button.ADS) !== 0;
    const aspect =
      typeof window !== 'undefined' && window.innerHeight > 0
        ? window.innerWidth / window.innerHeight
        : 16 / 9;
    const sensitivity = computeLookSensitivity(settings, { aiming, aspect });
    const next = applyLookDelta(
      { yaw: this.input.yaw, pitch: this.input.pitch },
      event.movementX,
      event.movementY,
      sensitivity,
      settings.invertY,
    );
    this.input = { ...this.input, yaw: next.yaw, pitch: next.pitch };
  };

  private onPointerLockChange = (): void => {
    if (typeof document === 'undefined') return;
    const locked = document.pointerLockElement instanceof HTMLCanvasElement;
    this.pointerLocked = locked;
    this.pointerLockClickPending = false;
    if (!locked) {
      // Esc/切窗丢失指针锁：立即释放所有按住与缓冲输入，避免粘键。
      this.inputController.clearAll();
      this.input = { ...this.input, moveX: 0, moveZ: 0, buttons: 0 };
    }
  };

  private onMouseUp = (event: MouseEvent): void => {
    this.inputController.mouseUp(event.button);
  };

  private onContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('.scene')) event.preventDefault();
  };

  private onBlur = (): void => {
    this.inputController.clearAll();
    this.input = { ...this.input, moveX: 0, moveZ: 0, buttons: 0 };
  };

  private installDebugWindow(): void {
    if (this.debugInstalled || typeof window === 'undefined') return;
    const w = window as unknown as {
      __netDebug?: {
        getDebug: () => GameSessionDebug;
        setVirtualInput: (partial: Partial<VirtualInput>) => void;
        disconnect: () => void;
        session: GameSession;
      };
    };
    w.__netDebug = {
      getDebug: () => this.getDebug(),
      setVirtualInput: (partial) => this.setVirtualInput(partial),
      disconnect: () => this.disconnect(),
      session: this,
    };
    this.debugInstalled = true;
  }

  private removeDebugWindow(): void {
    if (!this.debugInstalled || typeof window === 'undefined') return;
    const w = window as unknown as {
      __netDebug?: { session?: GameSession };
    };
    if (w.__netDebug?.session === this) delete w.__netDebug;
    this.debugInstalled = false;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    // 复选框/滑杆/按钮在设置面板中聚焦时不拦截游戏输入（面板已 setInputBlocked）。
    return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(type);
  }
  return false;
}

function vehicleDenyReasonLabel(reason: string): string {
  switch (reason) {
    case 'vehicle_full':
      return '座位已满';
    case 'seat_occupied':
      return '座位已被占用';
    case 'invalid_seat':
      return '无效座位';
    case 'too_far':
      return '距离过远';
    case 'invalid_vehicle':
      return '无效载具';
    case 'destroyed':
      return '载具已摧毁';
    case 'already_riding':
      return '已在载具内';
    case 'not_in_vehicle':
      return '未乘坐载具';
    case 'same_seat':
      return '已是该座位';
    case 'dead':
      return '阵亡状态';
    case 'no_free_seat':
      return '没有空座';
    case 'height_mismatch':
      return '高度不匹配';
    case 'vehicle_airborne':
      return '载具在空中';
    case 'not_gunner':
      return '不在机枪位';
    case 'gun_cooldown':
      return '射速冷却中';
    case 'gun_overheated':
      return '机枪过热';
    case 'gun_no_ammo':
      return '机枪无弹药';
    case 'gun_reloading':
      return '机枪换弹中';
    case 'reload_full_mag':
      return '弹链已满';
    case 'reload_no_reserve':
      return '无备弹';
    default:
      return reason || '未知原因';
  }
}
