import {
  Button,
  EventKind,
  MAX_PITCH,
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
  decodeSnapshot,
  decodeSnapshotHeader,
  decodeSquadState,
  encodeHandshake,
  encodeInput,
  encodeLoadoutRequest,
  encodeMedicalRequest,
  encodeRespawnRequest,
  encodeSnapshotAck,
  encodeSquadRequest,
  SnapshotAckFlags,
  type AuthorityState,
  type ClientInput,
  type DestructionState,
  type Event,
  type LoadoutState,
  type MatchState,
  type MedicalState,
  type Snapshot,
  type SquadState,
} from '../protocol';
import { CombatEffects, type CombatEffectsState } from '../combat/effects';
import {
  SoundEventRouter,
  createWindowAudioSink,
  type SoundEventRouterDebug,
} from '../audio/event-mapping';
import type { Vec3Position } from '../audio/types';
import {
  defaultPrimaryWeapon,
  getWeaponById,
  getWeaponByNumericId,
  weaponAudioSlot,
} from '../combat/weapons';
import type { PlayerLoadout } from '../classes/loadout';
import type { CollisionWorld, Vec3 } from './collision';
import { loadDefaultCollisionWorld } from './default-world';
import { FIXED_DT, type MoveConfig, type PlayerMoveState } from './movement';
import { MovementPredictor } from './predictor';
import { EventFeed, type FeedEntry } from './event-feed';
import { MedicalAction } from '../protocol';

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
  match: MatchState | null;
  loadout?: LoadoutState | null;
  medical?: MedicalState | null;
  squad?: SquadState | null;
  squadDenied?: SquadDeniedInfo | null;
  feed: FeedEntry[];
  audio?: SoundEventRouterDebug;
  roomId: string;
}

export interface SquadDeniedInfo {
  reason: string;
  action: number;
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
  readonly world: CollisionWorld;
  readonly predictor: MovementPredictor;
  readonly combat: CombatEffects;
  readonly feed = new EventFeed(8);
  readonly audioRouter: SoundEventRouter;
  readonly url: string;

  private readonly token: string;
  private readonly clientVersion: string;
  private readonly roomId: string;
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
  private snapshotHistory = new Map<number, Snapshot>();
  private sentAt = new Map<number, number>();
  private latencyMs = 0;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private keys = new Set<string>();
  private mouseButtons = 0;
  private prevButtons = 0;
  private combatInitialized = false;
  private input: VirtualInput = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 };
  private virtualInput: Partial<VirtualInput> = {};
  private pointerLocked = false;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((err: Error) => void) | null = null;
  private keyboardAttached = false;
  private debugInstalled = false;
  private snapshotListeners = new Set<(snapshot: Snapshot) => void>();
  private destructionKeyframe: DestructionState | null = null;
  private destructionStateListeners = new Set<(state: DestructionState) => void>();
  private destructionEventListeners = new Set<(ev: Event) => void>();
  private entityPositions = new Map<number, Vec3Position>();
  private suppressServerSound = false;
  private wasGrounded = true;
  private stepAccum = 0;

  constructor(options: GameSessionOptions) {
    this.token = options.token;
    this.url = options.url ?? defaultGameUrl();
    this.world = options.world ?? loadDefaultCollisionWorld();
    this.predictor = new MovementPredictor(this.world, { config: options.config });
    this.clientVersion = options.clientVersion ?? 'battlebit-client-t8';
    this.roomId = options.roomId ?? '';
    this.initialLoadout = options.loadout ?? null;
    this.attachKeyboardEnabled = options.attachKeyboard ?? true;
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
        weaponAudioSlot,
      });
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
    this.feed.reset();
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
        this.cleanupKeyboard();
        this.removeDebugWindow();
      };
    });
  }

  disconnect(): void {
    this.stopLoop();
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

  /** 最近一次服务器下发的 Conquest 状态（无则为 null）。 */
  getMatchState(): MatchState | null {
    return this.matchState;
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

  /** 第一人称相机使用的本地玩家显示位姿（含预测平滑偏移）。 */
  getLocalPose(): {
    pos: Vec3;
    yaw: number;
    pitch: number;
    aiming: boolean;
    sprinting: boolean;
  } | null {
    if (!this.predictor.hasAuthority) return null;
    const disp = this.predictor.getDisplayState();
    return {
      pos: disp.pos,
      yaw: disp.yaw,
      pitch: disp.pitch,
      aiming: (this.input.buttons & Button.ADS) !== 0,
      sprinting: disp.sprinting,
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
      match: this.matchState,
      loadout: this.loadoutState,
      medical: this.medicalState,
      squad: this.squadState,
      squadDenied: this.squadDenied,
      feed: this.feed.getEntries(),
      audio: this.audioRouter.getDebugState(),
      roomId: this.roomId,
    };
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
        this.status = 'connected';
        this.error = null;
        if (this.attachKeyboardEnabled) this.attachKeyboard();
        this.installDebugWindow();
        this.startLoop();
        if (this.connectResolve) {
          const resolve = this.connectResolve;
          this.connectResolve = null;
          this.connectReject = null;
          resolve();
        }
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
          this.combat.initializeLocalWeapon(primary ?? defaultPrimaryWeapon());
        }
        this.predictor.applyAuthority(auth);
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
        break;
      }
      case MessageType.LoadoutState: {
        const state = decodeLoadoutState(data);
        this.loadoutState = state;
        if (state.classId && state.playerId) {
          this.playerClasses.set(state.playerId, state.classId);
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
      case MessageType.Event: {
        const ev = decodeEvent(data);
        if (ev.kind === EventKind.PlayerJoined && this.combat.getLocalPlayerId() === 0) {
          this.combat.setLocalPlayerId(ev.actorId);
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
          localPosition,
          lookupPosition: (id) => this.entityPositions.get(id),
        });
        this.suppressServerSound = true;
        try {
          this.combat.onServerEvent(ev);
        } finally {
          this.suppressServerSound = false;
        }
        this.feed.apply(ev, localId);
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
    const loop = () => {
      this.tickTimer = null;
      if (!this.ws || this.ws.readyState !== 1) return;
      this.updateInputFromKeys();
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
        const firePressed =
          (input.buttons & Button.Fire) !== 0 && (this.prevButtons & Button.Fire) === 0;
        this.prevButtons = input.buttons;
        if (
          firePressed &&
          !this.combat.getState().hud.dead &&
          !this.combat.getState().hud.downed &&
          !this.medicalState?.downed
        ) {
          const st = this.predictor.getDisplayState();
          const cp = Math.cos(input.pitch);
          const dir = {
            x: -Math.sin(input.yaw) * cp,
            y: Math.sin(input.pitch),
            z: -Math.cos(input.yaw) * cp,
          };
          const weapon =
            getWeaponByNumericId(this.combat.getState().hud.weaponNumericId) ?? defaultPrimaryWeapon();
          this.combat.onLocalFire({ x: st.pos.x, y: st.pos.y + 1.4, z: st.pos.z }, dir, weapon);
        }
        this.predictor.applyLocalInput(input);
        this.sentAt.set(input.seq, performance.now());
        if (this.sentAt.size > 240) {
          const oldest = this.sentAt.keys().next().value;
          if (oldest !== undefined) this.sentAt.delete(oldest);
        }
        try {
          this.ws.send(sendableBytes(encodeInput(input)));
        } catch {
          // The close handler will transition status.
        }
      }
      this.tickTimer = setTimeout(loop, 1000 / 60);
    };
    loop();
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

  private updateInputFromKeys(): void {
    if (!this.attachKeyboardEnabled) return;
    const k = this.keys;
    let moveX = 0;
    let moveZ = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) moveZ -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) moveZ += 1;
    if (k.has('KeyD') || k.has('ArrowRight')) moveX += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) moveX -= 1;
    let buttons = 0;
    if (k.has('ShiftLeft') || k.has('ShiftRight')) buttons |= Button.Sprint;
    if (k.has('Space')) buttons |= Button.Jump;
    if (k.has('KeyR')) buttons |= Button.Reload;
    if (k.has('KeyQ')) buttons |= Button.SwitchWeapon;
    if (k.has('Digit1')) buttons |= Button.WeaponSlot1;
    if (k.has('Digit2')) buttons |= Button.WeaponSlot2;
    buttons |= this.mouseButtons;
    // Virtual input is additive so tests/automation can drive movement and
    // firing without relying on real keyboard/mouse hardware events.
    moveX = Math.max(-1, Math.min(1, moveX + (this.virtualInput.moveX ?? 0)));
    moveZ = Math.max(-1, Math.min(1, moveZ + (this.virtualInput.moveZ ?? 0)));
    buttons |= this.virtualInput.buttons ?? 0;
    // 倒地/阵亡期间本地限制移动与战斗输入（服务器仍权威拒绝并审计）。
    if (this.medicalState?.downed || this.medicalState?.dead || this.combat.getState().hud.dead) {
      moveX = 0;
      moveZ = 0;
      buttons = 0;
    }
    this.input = { ...this.input, moveX, moveZ, buttons };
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
    this.keys.clear();
    this.mouseButtons = 0;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    this.keys.add(event.code);
    if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      switch (event.code) {
        case 'KeyF':
          this.sendMedicalRequest(MedicalAction.DragToggle, 0);
          break;
        case 'KeyH':
          this.sendMedicalRequest(MedicalAction.BandageSelf, 0);
          break;
        case 'KeyG':
          this.sendMedicalRequest(MedicalAction.MedicKitUse, 0);
          break;
        case 'KeyP':
          this.sendMedicalRequest(MedicalAction.MedicKitPlace, 0);
          break;
        case 'KeyX':
          this.sendMedicalRequest(MedicalAction.GiveUp, 0);
          break;
        default:
          break;
      }
    }
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private onMouseDown = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (target?.closest?.('.panel')) return;
    if (event.button === 0) this.mouseButtons |= Button.Fire;
    if (event.button === 2) this.mouseButtons |= Button.ADS;
    if (
      event.button === 0 &&
      target instanceof HTMLCanvasElement &&
      typeof target.requestPointerLock === 'function' &&
      typeof document !== 'undefined' &&
      document.pointerLockElement !== target
    ) {
      try {
        target.requestPointerLock();
      } catch {
        // Pointer lock is optional (headless/embedded browsers may reject it).
      }
    }
  };

  private onMouseMove = (event: MouseEvent): void => {
    if (!this.pointerLocked) return;
    const sensitivity = 0.0022;
    const yaw = this.input.yaw - event.movementX * sensitivity;
    const pitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, this.input.pitch - event.movementY * sensitivity),
    );
    this.input = { ...this.input, yaw, pitch };
  };

  private onPointerLockChange = (): void => {
    if (typeof document === 'undefined') return;
    this.pointerLocked = document.pointerLockElement instanceof HTMLCanvasElement;
  };

  private onMouseUp = (event: MouseEvent): void => {
    if (event.button === 0) this.mouseButtons &= ~Button.Fire;
    if (event.button === 2) this.mouseButtons &= ~Button.ADS;
  };

  private onContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('.scene')) event.preventDefault();
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.mouseButtons = 0;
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
