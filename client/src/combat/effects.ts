import {
  AuthorityFlags,
  EventKind,
  type Event,
  type Snapshot,
  type EntityState,
} from '../protocol';
import type { WeaponConfig } from './weapons';
import { rpgNumericId } from './engineer';
import {
  CombatFeedbackController,
  type CombatFeedbackConfigPatch,
  type CombatFeedbackState,
  type FeedbackEventResult,
  type ShakeOffset,
} from './feedback';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface DecalSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  kind: string;
  serial: number;
}

/**
 * Fixed-capacity ring pool for bullet impact decals. Slots are reused in
 * order; the pool never grows beyond capacity.
 */
export class DecalPool {
  readonly capacity: number;
  private readonly slots: DecalSlot[];
  private cursor = 0;
  spawned = 0;
  reuses = 0;

  constructor(capacity = 32) {
    if (!Number.isFinite(capacity) || capacity < 1) {
      throw new Error(`DecalPool capacity must be >= 1, got ${String(capacity)}`);
    }
    this.capacity = Math.floor(capacity);
    this.slots = Array.from({ length: this.capacity }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      kind: '',
      serial: 0,
    }));
  }

  spawn(position: Vec3, kind = 'impact'): DecalSlot {
    const slot = this.slots[this.cursor];
    if (slot.active) {
      this.reuses += 1;
    }
    this.cursor = (this.cursor + 1) % this.capacity;
    slot.active = true;
    slot.x = position.x;
    slot.y = position.y;
    slot.z = position.z;
    slot.kind = kind;
    this.spawned += 1;
    slot.serial = this.spawned;
    return { ...slot };
  }

  activeCount(): number {
    let n = 0;
    for (const s of this.slots) if (s.active) n += 1;
    return n;
  }

  getSlots(): DecalSlot[] {
    return this.slots.map((s) => ({ ...s }));
  }

  /** 只读内部槽位数组（渲染层每帧同步用，避免克隆分配）。 */
  getRawSlots(): readonly DecalSlot[] {
    return this.slots;
  }

  clear(): void {
    for (const s of this.slots) {
      s.active = false;
      s.x = 0;
      s.y = 0;
      s.z = 0;
      s.kind = '';
      s.serial = 0;
    }
    this.cursor = 0;
    this.reuses = 0;
  }
}

export interface TracerState {
  id: number;
  origin: Vec3;
  direction: Vec3;
  length: number;
  ttl: number;
  maxTtl: number;
  local: boolean;
}

export interface CombatHudState {
  health: number;
  armor: number;
  dead: boolean;
  downed?: boolean;
  ammo: number;
  reserve: number;
  weaponNumericId: number;
  reloading: boolean;
  switching: boolean;
  ads: boolean;
  kills: number;
  deaths: number;
  /** T23 engineer tool HUD (RPG variant/ammo, repair progress). */
  toolId?: string;
  rpgVariant?: string;
  rpgAmmo?: number;
  rpgReserve?: number;
  repairActive?: boolean;
  repairTargetId?: number;
  repairHealth?: number;
  repairMaxHealth?: number;
  toolNotice?: string;
}

export interface ExplosionState {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  variant: string;
  ttl: number;
  maxTtl: number;
}

export interface WeaponFeelMirrorState {
  spreadRad: number;
  ads: boolean;
  bloomRad: number;
  shotIndex: number;
  aimOffsetPitch: number;
  aimOffsetYaw: number;
  cameraKickPitch: number;
  cameraKickYaw: number;
}

export interface DamageDirectionState {
  angleDeg: number;
  ttl: number;
  maxTtl: number;
}

export interface PlayerDeathInfo {
  actorId: number;
  weaponNumericId: number;
  headshot: boolean;
  tick: number;
}

export interface CombatEffectsState {
  recoilPitch: number;
  recoilYaw: number;
  muzzleFlash: number;
  hitMarker: number;
  hitHeadshot: boolean;
  hitKilled: boolean;
  damageFlash: number;
  repairFlash?: number;
  tracers: TracerState[];
  explosions?: ExplosionState[];
  decalCapacity: number;
  decalActive: number;
  decalSpawned: number;
  decalReuses: number;
  hud: CombatHudState;
  /** #154 动态散布/准星状态（可选，保持旧测试夹具兼容）。 */
  feel?: WeaponFeelMirrorState;
  /** #154 受击方向红弧（可选）。 */
  damageDirection?: DamageDirectionState | null;
  /** #154 hit-stop 剩余秒数/本地表现时间缩放。 */
  hitStopRemaining?: number;
  timeScale?: number;
  /** #154 震屏偏移（未乘设置强度；由相机层缩放）。 */
  shake?: ShakeOffset;
  flashCountLastSecond?: number;
  /** 最近一次本地死亡来源（击杀者/武器/爆头），重生时清空。 */
  deathInfo?: PlayerDeathInfo | null;
  /** 服务器权威换弹进度（0–1，非换弹时为 0）。 */
  reloadProgress?: number;
}

export interface CombatEffectsOptions {
  maxDecals?: number;
  maxTracers?: number;
  tracerLength?: number;
  recoilRecovery?: number;
  muzzleFlashDuration?: number;
  tracerDuration?: number;
  hitMarkerDuration?: number;
  headshotMarkerDuration?: number;
  killMarkerDuration?: number;
  damageFlashDuration?: number;
  sound?: (slotId: string, options?: { position?: Vec3; volume?: number }) => void;
  weaponAudioSlot?: (numericId: number) => string;
  feedback?: CombatFeedbackConfigPatch;
}

export interface CombatEventContext {
  attackerPosition?: Vec3;
  localPosition?: Vec3;
  localYaw?: number;
}

/** 受击方向角（度）：0 正前，+90 正右，±180 后方（与目标朝向约定一致）。 */
export function computeDamageAngleDeg(
  localPos: Vec3,
  localYaw: number,
  sourcePos: Vec3,
): number {
  const dx = sourcePos.x - localPos.x;
  const dz = sourcePos.z - localPos.z;
  if (Math.hypot(dx, dz) < 1e-6) return 0;
  const forwardX = -Math.sin(localYaw);
  const forwardZ = -Math.cos(localYaw);
  const rightX = Math.cos(localYaw);
  const rightZ = -Math.sin(localYaw);
  return (Math.atan2(dx * rightX + dz * rightZ, dx * forwardX + dz * forwardZ) * 180) / Math.PI;
}

function defaultWeaponAudioSlot(): string {
  return 'weapon_fire_rifle';
}

function normalizeDirection(direction: Vec3): Vec3 {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(len) || len < 1e-9) {
    return { x: 0, y: 0, z: -1 };
  }
  return { x: direction.x / len, y: direction.y / len, z: direction.z / len };
}

/**
 * Client-side visual echo for authoritative combat. It never simulates
 * projectile trajectories, collision or damage: local fire produces instant
 * visual recoil/muzzle/tracer feedback only; decals, hit markers, HUD ammo and
 * damage state come from server events/snapshots.
 */
export class CombatEffects {
  readonly decals: DecalPool;
  readonly maxTracers: number;
  readonly tracerLength: number;
  readonly recoilRecovery: number;
  readonly muzzleFlashDuration: number;
  readonly tracerDuration: number;
  readonly hitMarkerDuration: number;
  readonly headshotMarkerDuration: number;
  readonly killMarkerDuration: number;
  readonly damageFlashDuration: number;

  private readonly sound?: CombatEffectsOptions['sound'];
  private readonly weaponAudioSlot: (numericId: number) => string;
  private readonly feedback: CombatFeedbackController;
  private feelState: WeaponFeelMirrorState = {
    spreadRad: 0.01,
    ads: false,
    bloomRad: 0,
    shotIndex: 0,
    aimOffsetPitch: 0,
    aimOffsetYaw: 0,
    cameraKickPitch: 0,
    cameraKickYaw: 0,
  };
  private localPosition: Vec3 | null = null;
  private localYaw = 0;

  private localPlayerId = 0;
  private recoilPitch = 0;
  private recoilYaw = 0;
  private muzzleFlash = 0;
  private hitMarker = 0;
  private hitHeadshot = false;
  private hitKilled = false;
  private damageFlash = 0;
  private deathInfo: PlayerDeathInfo | null = null;
  private reloadActive = false;
  private reloadElapsed = 0;
  private reloadDuration = 0;
  private repairFlash = 0;
  private tracers: TracerState[] = [];
  private explosions: ExplosionState[] = [];
  private nextTracerId = 1;
  private nextExplosionId = 1;
  private fireCount = 0;
  maxExplosions = 16;
  explosionDuration = 0.45;
  lastMuzzlePosition: Vec3 | null = null;
  lastFireDirection: Vec3 | null = null;

  private hud: CombatHudState = {
    health: 100,
    armor: 0,
    dead: false,
    downed: false,
    ammo: 0,
    reserve: 0,
    weaponNumericId: 0,
    reloading: false,
    switching: false,
    ads: false,
    kills: 0,
    deaths: 0,
    toolId: '',
    rpgVariant: 'heat',
    rpgAmmo: 0,
    rpgReserve: 0,
    repairActive: false,
    repairTargetId: 0,
    repairHealth: 0,
    repairMaxHealth: 0,
    toolNotice: '',
  };

  constructor(options: CombatEffectsOptions = {}) {
    this.decals = new DecalPool(options.maxDecals ?? 32);
    this.maxTracers = Math.max(1, Math.floor(options.maxTracers ?? 32));
    this.tracerLength = options.tracerLength ?? 80;
    this.recoilRecovery = options.recoilRecovery ?? 12;
    this.muzzleFlashDuration = options.muzzleFlashDuration ?? 0.045;
    this.tracerDuration = options.tracerDuration ?? 0.06;
    this.hitMarkerDuration = options.hitMarkerDuration ?? 0.22;
    this.headshotMarkerDuration = options.headshotMarkerDuration ?? 0.26;
    this.killMarkerDuration = options.killMarkerDuration ?? 0.34;
    this.damageFlashDuration = options.damageFlashDuration ?? 0.25;
    this.sound = options.sound;
    this.weaponAudioSlot = options.weaponAudioSlot ?? defaultWeaponAudioSlot;
    this.feedback = new CombatFeedbackController({
      flash: { durationSeconds: this.damageFlashDuration },
      ...(options.feedback ?? {}),
    });
  }

  setLocalTransform(pos: Vec3 | null, yaw = 0): void {
    this.localPosition = pos ? { ...pos } : null;
    this.localYaw = yaw;
  }

  setWeaponFeelState(partial: Partial<WeaponFeelMirrorState>): void {
    this.feelState = { ...this.feelState, ...partial };
  }

  applyFeedbackSettings(settings: { reducedMotion?: boolean; hitStopScale?: number }): void {
    if (settings.reducedMotion !== undefined) {
      this.feedback.setReducedMotion(Boolean(settings.reducedMotion));
    }
    if (settings.hitStopScale !== undefined) {
      this.feedback.setHitStopScale(settings.hitStopScale);
    }
  }

  getFeedbackController(): CombatFeedbackController {
    return this.feedback;
  }

  getFeedbackState(): CombatFeedbackState {
    return this.feedback.getState();
  }

  getShakeOffset(): ShakeOffset {
    return this.feedback.getShakeOffset();
  }

  getHitStopTimeScale(): number {
    return this.feedback.timeScale;
  }

  private damageAngleFor(ctx?: CombatEventContext): number {
    const local = ctx?.localPosition ?? this.localPosition;
    const source = ctx?.attackerPosition;
    if (!local || !source || (source.x === 0 && source.y === 0 && source.z === 0)) return 0;
    return computeDamageAngleDeg(local, ctx?.localYaw ?? this.localYaw, source);
  }

  private triggerSmallHit(headshot: boolean): FeedbackEventResult {
    return this.feedback.onLocalHit(headshot);
  }

  /** Show a hit marker with type-specific hold (normal / headshot / kill). */
  private showHitMarker(headshot: boolean, kill = false): void {
    const duration = kill
      ? this.killMarkerDuration
      : headshot
        ? this.headshotMarkerDuration
        : this.hitMarkerDuration;
    this.hitMarker = Math.max(this.hitMarker, duration);
    if (headshot || kill) this.hitHeadshot = headshot;
    if (kill) this.hitKilled = true;
  }

  private resetReloadProgress(): void {
    this.reloadActive = false;
    this.reloadElapsed = 0;
    this.reloadDuration = 0;
  }

  private syncFlashFromFeedback(): void {
    this.damageFlash = this.feedback.getState().flashRemaining;
  }

  setLocalPlayerId(id: number): void {
    this.localPlayerId = id;
  }

  getLocalPlayerId(): number {
    return this.localPlayerId;
  }

  /** Local fire counter (incremented by onLocalFire; visual animation only). */
  getFireCount(): number {
    return this.fireCount;
  }

  /** Authoritative ToolState mirror for Engineer HUD (variant/ammo/repair). */
  syncToolState(tool: {
    accepted: boolean;
    reason: string;
    toolId: string;
    variant: string;
    variants: Array<{ id: string; ammo: number; reserve: number }>;
    repairing: boolean;
    targetId: number;
    targetHealth: number;
    targetMaxHealth: number;
  }): void {
    const active = tool.variants.find((v) => v.id === tool.variant);
    this.hud = {
      ...this.hud,
      toolId: tool.toolId,
      rpgVariant: tool.variant || this.hud.rpgVariant,
      rpgAmmo: active ? active.ammo : this.hud.rpgAmmo,
      rpgReserve: active ? active.reserve : this.hud.rpgReserve,
      repairActive: tool.repairing,
      repairTargetId: tool.targetId || this.hud.repairTargetId,
      repairHealth: tool.targetMaxHealth > 0 ? tool.targetHealth : this.hud.repairHealth,
      repairMaxHealth: tool.targetMaxHealth > 0 ? tool.targetMaxHealth : this.hud.repairMaxHealth,
      toolNotice: tool.accepted ? '' : tool.reason,
    };
  }

  initializeLocalWeapon(weapon: WeaponConfig): void {
    this.hud = {
      ...this.hud,
      weaponNumericId: weapon.numericId,
      ammo: weapon.magazineSize,
      reserve: weapon.reserveAmmo,
      reloading: false,
      switching: false,
      ads: false,
      dead: false,
    };
  }

  syncLocalEntity(entity: EntityState): void {
    const us = this.localPlayerId;
    if (us === 0 || entity.id !== us) return;
    this.hud = {
      ...this.hud,
      health: entity.health,
      armor: entity.armor,
      dead: (entity.flags & AuthorityFlags.Dead) !== 0 || (entity.health === 0 && (entity.flags & AuthorityFlags.Downed) === 0),
      downed: (entity.flags & AuthorityFlags.Downed) !== 0,
      ads: (entity.flags & AuthorityFlags.ADS) !== 0,
      reloading: (entity.flags & AuthorityFlags.Reloading) !== 0,
      switching: (entity.flags & AuthorityFlags.Switching) !== 0,
    };
    if (!this.hud.reloading) this.resetReloadProgress();
  }

  syncSnapshot(snapshot: Snapshot): void {
    const us = this.localPlayerId;
    if (us === 0) return;
    const self = snapshot.entities.find((e) => e.id === us);
    if (self) this.syncLocalEntity(self);
  }

  /**
   * Immediate local visual feedback for a fire button press. Only visual
   * recoil, muzzle flash and tracer are triggered; no damage, hit marker,
   * decal, ammo decrement or ballistics prediction happens here.
   */
  onLocalFire(origin: Vec3, direction: Vec3, weapon?: WeaponConfig): void {
    const dir = normalizeDirection(direction);
    this.fireCount += 1;
    this.triggerSmallHit(false);
    const recoilPitch = weapon?.recoil.pitch ?? 0.012;
    const recoilYaw = weapon?.recoil.yaw ?? 0.006;
    this.recoilPitch += recoilPitch;
    this.recoilYaw += (this.fireCount % 2 === 0 ? 1 : -1) * recoilYaw;
    this.muzzleFlash = this.muzzleFlashDuration;
    this.lastMuzzlePosition = { ...origin };
    this.lastFireDirection = { ...dir };
    this.addTracer(origin, dir, true);
    this.emitSound(weapon?.audioSlot ?? 'weapon_fire_rifle', { position: origin, volume: 0.85 });
  }

  onServerEvent(ev: Event, ctx?: CombatEventContext): void {
    const isLocalActor = this.localPlayerId !== 0 && ev.actorId === this.localPlayerId;
    const isLocalTarget = this.localPlayerId !== 0 && ev.targetId === this.localPlayerId;
    switch (ev.kind) {
      case EventKind.VehicleGunFired: {
        const origin = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
        const dir = normalizeDirection({
          x: ev.dirX ?? 0,
          y: ev.dirY ?? 0,
          z: ev.dirZ ?? -1,
        });
        this.muzzleFlash = this.muzzleFlashDuration;
        this.lastMuzzlePosition = origin;
        this.lastFireDirection = dir;
        this.addTracer(origin, dir, isLocalActor);
        // Audio is routed from the server event mapping (vehicle_weapon).
        break;
      }
      case EventKind.ShotFired: {
        const origin = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
        const dir = normalizeDirection({
          x: ev.dirX ?? 0,
          y: ev.dirY ?? 0,
          z: ev.dirZ ?? -1,
        });
        this.addTracer(origin, dir, isLocalActor);
        if (!isLocalActor) {
          // Remote shots flash/sound at their authoritative muzzle position.
          this.muzzleFlash = this.muzzleFlashDuration;
          this.lastMuzzlePosition = origin;
          this.lastFireDirection = dir;
          this.emitSound(this.weaponAudioSlot(ev.param1), { position: origin, volume: 0.75 });
        }
        if (isLocalActor) {
          if (ev.param1 === rpgNumericId()) {
            this.hud = { ...this.hud, rpgAmmo: ev.param2 };
          } else {
            this.hud = { ...this.hud, ammo: ev.param2 };
          }
          this.muzzleFlash = Math.max(this.muzzleFlash, this.muzzleFlashDuration * 0.6);
          this.lastMuzzlePosition = origin;
          this.lastFireDirection = dir;
        }
        break;
      }
      case EventKind.RPGExploded: {
        const pos = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
        this.explosions.push({
          id: this.nextExplosionId++,
          x: pos.x,
          y: pos.y,
          z: pos.z,
          radius: ev.value > 0 ? ev.value : 6,
          variant: ev.text || 'heat',
          ttl: this.explosionDuration,
          maxTtl: this.explosionDuration,
        });
        if (this.explosions.length > this.maxExplosions) {
          this.explosions.splice(0, this.explosions.length - this.maxExplosions);
        }
        this.emitSound('explosion', { position: pos, volume: 0.95 });
        this.muzzleFlash = Math.max(this.muzzleFlash, this.muzzleFlashDuration * 0.4);
        const local = ctx?.localPosition ?? this.localPosition;
        if (local) {
          this.feedback.onExplosion(Math.hypot(pos.x - local.x, pos.y - local.y, pos.z - local.z));
        }
        break;
      }
      case EventKind.VehicleShellExploded: {
        const pos = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
        this.explosions.push({
          id: this.nextExplosionId++,
          x: pos.x,
          y: pos.y,
          z: pos.z,
          radius: ev.value > 0 ? ev.value : 5,
          variant: ev.text || '25mm',
          ttl: this.explosionDuration,
          maxTtl: this.explosionDuration,
        });
        if (this.explosions.length > this.maxExplosions) {
          this.explosions.splice(0, this.explosions.length - this.maxExplosions);
        }
        this.emitSound('explosion', { position: pos, volume: 0.9 });
        this.muzzleFlash = Math.max(this.muzzleFlash, this.muzzleFlashDuration * 0.4);
        const local = ctx?.localPosition ?? this.localPosition;
        if (local) {
          this.feedback.onExplosion(Math.hypot(pos.x - local.x, pos.y - local.y, pos.z - local.z));
        }
        break;
      }
      case EventKind.PlaceableDetonated: {
        const pos = { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
        const local = ctx?.localPosition ?? this.localPosition;
        if (local) {
          this.feedback.onExplosion(Math.hypot(pos.x - local.x, pos.y - local.y, pos.z - local.z));
        }
        break;
      }
      case EventKind.AmmoVariantChanged: {
        if (isLocalActor) {
          this.hud = {
            ...this.hud,
            rpgVariant: ev.text || this.hud.rpgVariant,
            rpgAmmo: ev.param2,
            rpgReserve: Math.max(0, Math.round(ev.value)),
            toolNotice: '',
          };
          this.emitSound('weapon_switch', { volume: 0.7 });
        }
        break;
      }
      case EventKind.RepairState: {
        if (isLocalActor) {
          this.repairFlash = this.damageFlashDuration;
          this.hud = {
            ...this.hud,
            repairActive: true,
            repairTargetId: ev.targetId,
            repairHealth: ev.param1,
            repairMaxHealth: ev.param2,
            toolNotice: '',
          };
        }
        break;
      }
      case EventKind.ToolDenied: {
        if (isLocalActor) {
          this.hud = { ...this.hud, toolNotice: ev.text || 'rejected' };
          this.emitSound('ui_error', { volume: 0.6 });
        }
        break;
      }
      case EventKind.BulletImpact: {
        const surface = ev.param1;
        if (surface === 0) {
          this.decals.spawn({ x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 }, ev.text || 'impact');
        }
        if (isLocalActor && ev.targetId !== 0 && surface === 1) {
          const headshot = (ev.param2 & 1) !== 0;
          this.showHitMarker(headshot);
          this.triggerSmallHit(headshot);
        }
        break;
      }
      case EventKind.CombatDamage: {
        const headshot = (ev.param2 & 1) !== 0;
        if (isLocalActor) {
          this.showHitMarker(headshot);
          this.emitSound('hit_marker', { volume: 0.9 });
          this.triggerSmallHit(headshot);
        }
        if (isLocalTarget) {
          this.feedback.onLocalDamaged(this.damageAngleFor(ctx));
          this.syncFlashFromFeedback();
          this.emitSound('damage_taken', { volume: 0.8 });
        }
        break;
      }
      case EventKind.PlayerDowned: {
        const headshot = (ev.param2 & 1) !== 0;
        if (isLocalTarget) {
          this.hud = { ...this.hud, downed: true, dead: false, health: 0 };
          this.deathInfo = {
            actorId: ev.actorId,
            weaponNumericId: ev.param1,
            headshot,
            tick: ev.tick,
          };
          this.feedback.onLocalDowned(this.damageAngleFor(ctx));
          this.syncFlashFromFeedback();
        }
        if (isLocalActor) {
          this.showHitMarker(headshot, true);
          this.feedback.onLocalKill(headshot);
        }
        break;
      }
      case EventKind.PlayerRevived: {
        if (isLocalTarget || isLocalActor) {
          this.hud = {
            ...this.hud,
            downed: false,
            dead: false,
            health: isLocalTarget ? Math.round(ev.value) : this.hud.health,
          };
        }
        break;
      }
      case EventKind.PlayerDied: {
        const headshot = (ev.param2 & 1) !== 0;
        if (isLocalTarget) {
          this.hud = { ...this.hud, dead: true, downed: false, health: 0, deaths: this.hud.deaths + 1 };
          this.deathInfo = {
            actorId: ev.actorId,
            weaponNumericId: ev.param1,
            headshot,
            tick: ev.tick,
          };
          this.feedback.onLocalDeath(this.damageAngleFor(ctx));
          this.syncFlashFromFeedback();
        }
        if (isLocalActor) {
          this.hud = { ...this.hud, kills: this.hud.kills + 1 };
          this.showHitMarker(headshot, true);
          this.feedback.onLocalKill(headshot);
        }
        break;
      }
      case EventKind.ReloadStarted: {
        if (isLocalActor) {
          this.hud = { ...this.hud, reloading: true };
          this.reloadActive = true;
          this.reloadElapsed = 0;
          this.reloadDuration = ev.value > 0 ? ev.value : 0;
          this.emitSound('weapon_reload', { volume: 0.7 });
        }
        break;
      }
      case EventKind.ReloadFinished: {
        if (isLocalActor) {
          this.hud = {
            ...this.hud,
            reloading: false,
            ammo: ev.param2,
            reserve: Math.max(0, Math.round(ev.value)),
          };
          this.resetReloadProgress();
        }
        break;
      }
      case EventKind.WeaponSwitched: {
        if (isLocalActor) {
          this.recoilPitch = 0;
          this.recoilYaw = 0;
          this.hud = {
            ...this.hud,
            reloading: false,
            switching: false,
            weaponNumericId: ev.param1,
            ammo: ev.param2,
            reserve: Math.max(0, Math.round(ev.value)),
          };
          this.resetReloadProgress();
        }
        break;
      }
      case EventKind.PlayerSpawned: {
        if (isLocalActor) {
          this.hud = {
            ...this.hud,
            dead: false,
            downed: false,
            health: 100,
            armor: 0,
            reloading: false,
            switching: false,
            ads: false,
          };
          this.damageFlash = 0;
          this.hitMarker = 0;
          this.hitKilled = false;
          this.hitHeadshot = false;
          this.deathInfo = null;
          this.resetReloadProgress();
          this.feedback.reset();
          this.syncFlashFromFeedback();
        }
        break;
      }
      default:
        break;
    }
  }

  update(dt: number): void {
    if (dt <= 0) return;
    if (this.reloadActive) {
      this.reloadElapsed += dt;
      if (this.reloadDuration > 0 && this.reloadElapsed >= this.reloadDuration + 0.15) {
        // Server event should have ended it; avoid a stuck full bar if lost.
        this.resetReloadProgress();
      }
    }
    this.feedback.update(dt);
    this.muzzleFlash = Math.max(0, this.muzzleFlash - dt);
    this.hitMarker = Math.max(0, this.hitMarker - dt);
    this.damageFlash = this.feedback.getState().flashRemaining;
    this.repairFlash = Math.max(0, this.repairFlash - dt);
    if (this.hitMarker === 0) this.hitKilled = false;
    if (this.explosions.length > 0) {
      let write = 0;
      for (let i = 0; i < this.explosions.length; i += 1) {
        const e = this.explosions[i];
        e.ttl -= dt;
        if (e.ttl > 0) {
          if (write !== i) this.explosions[write] = e;
          write += 1;
        }
      }
      this.explosions.length = write;
    }
    const decay = Math.exp(-this.recoilRecovery * dt);
    this.recoilPitch *= decay;
    this.recoilYaw *= decay;
    if (Math.abs(this.recoilPitch) < 1e-5) this.recoilPitch = 0;
    if (Math.abs(this.recoilYaw) < 1e-5) this.recoilYaw = 0;
    if (this.tracers.length > 0) {
      let write = 0;
      for (let i = 0; i < this.tracers.length; i += 1) {
        const t = this.tracers[i];
        t.ttl -= dt;
        if (t.ttl > 0) {
          if (write !== i) this.tracers[write] = t;
          write += 1;
        }
      }
      this.tracers.length = write;
    }
  }

  /** 只读活跃曳光数组（渲染层每帧同步用，避免 map/clone 分配）。 */
  getRawTracers(): readonly TracerState[] {
    return this.tracers;
  }

  getMuzzleFlash(): number {
    return this.muzzleFlash;
  }

  getState(): CombatEffectsState {
    return {
      recoilPitch: this.recoilPitch,
      recoilYaw: this.recoilYaw,
      muzzleFlash: this.muzzleFlash,
      hitMarker: this.hitMarker,
      hitHeadshot: this.hitHeadshot,
      hitKilled: this.hitKilled,
      damageFlash: this.damageFlash,
      repairFlash: this.repairFlash,
      tracers: this.tracers.map((t) => ({
        ...t,
        origin: { ...t.origin },
        direction: { ...t.direction },
      })),
      explosions: this.explosions.map((e) => ({ ...e })),
      decalCapacity: this.decals.capacity,
      decalActive: this.decals.activeCount(),
      decalSpawned: this.decals.spawned,
      decalReuses: this.decals.reuses,
      hud: { ...this.hud },
      feel: { ...this.feelState },
      damageDirection: (() => {
        const dir = this.feedback.getState().damageDirection;
        return dir ? { ...dir } : null;
      })(),
      hitStopRemaining: this.feedback.getState().hitStopRemaining,
      timeScale: this.feedback.timeScale,
      shake: this.feedback.getShakeOffset(),
      flashCountLastSecond: this.feedback.getState().flashCountLastSecond,
      deathInfo: this.deathInfo ? { ...this.deathInfo } : null,
      reloadProgress: this.reloadActive && this.reloadDuration > 0
        ? Math.max(0, Math.min(1, this.reloadElapsed / this.reloadDuration))
        : 0,
    };
  }

  private addTracer(origin: Vec3, direction: Vec3, local: boolean): void {
    const tracer: TracerState = {
      id: this.nextTracerId++,
      origin: { ...origin },
      direction: { ...direction },
      length: this.tracerLength,
      ttl: this.tracerDuration,
      maxTtl: this.tracerDuration,
      local,
    };
    this.tracers.push(tracer);
    if (this.tracers.length > this.maxTracers) {
      this.tracers.splice(0, this.tracers.length - this.maxTracers);
    }
  }

  private emitSound(slotId: string, options?: { position?: Vec3; volume?: number }): void {
    if (!this.sound) return;
    try {
      this.sound(slotId, options);
    } catch {
      // Audio failures must never break combat presentation.
    }
  }
}
