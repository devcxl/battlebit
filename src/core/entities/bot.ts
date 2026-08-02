/**
 * Bot 实体（技术方案 §7.1）。
 * 聚合 FSM + 感知 + 路径 + 武器引用。
 */

import { type Vec3, vec3 } from '../engine/math';
import { FSM } from '../ai/fsm';
import { canSee, LOST_TARGET_TIMEOUT } from '../ai/perception';
import { NavMesh } from '../ai/navmesh';
import { SpatialHash } from '../physics/spatial-hash';
import { moveCapsule, PLAYER_RADIUS, PLAYER_HEIGHT } from '../physics/collision';
import type { ControlPoint } from '../capture/control-point';

export type BotState = 'patrol' | 'seek' | 'combat' | 'capture' | 'respawn';

export class Bot {
  id: string;
  team: 'blue' | 'red';
  pos: Vec3;
  yaw = 0;
  hp = 100;
  armor = 100;
  alive = true;
  rng: () => number;

  fsm: FSM<Bot>;
  path: Vec3[] = [];
  pathIndex = 0;
  lostTargetTimer = 0;
  fireCooldown = 0;
  patrolTimer = 0;
  patrolTarget: Vec3 | null = null;

  private navmesh: NavMesh;
  private hash: SpatialHash;
  private targetPlayerPos: Vec3 | null = null;
  private controlPoints: ControlPoint[] = [];
  private captureTarget: Vec3 | null = null;

  constructor(id: string, team: 'blue' | 'red', pos: Vec3, navmesh: NavMesh, hash: SpatialHash, rng: () => number, controlPoints: ControlPoint[] = []) {
    this.id = id;
    this.team = team;
    this.pos = vec3(pos.x, pos.y, pos.z);
    this.navmesh = navmesh;
    this.hash = hash;
    this.rng = rng;
    this.controlPoints = controlPoints;
    this.fsm = new FSM<Bot>('patrol');
    this.registerStates();
  }

  /** 更新据点引用（对局开始/重开时调用） */
  setControlPoints(cps: ControlPoint[]): void {
    this.controlPoints = cps;
  }

  private registerStates(): void {
    this.fsm.register('patrol', {
      canExitTo: ['seek', 'capture', 'respawn'],
      enter: () => { this.path = []; this.patrolTimer = 5; },
      update: (_ctx, dt) => {
        this.patrolTimer -= dt;
        if (this.patrolTimer <= 0 || this.path.length === 0) {
          const pt = this.navmesh.findPath(this.pos, this.randomReachablePoint());
          if (pt.length > 0) this.path = pt;
          this.patrolTimer = 5 + this.rng() * 3;
        }
      },
    });

    this.fsm.register('seek', {
      canExitTo: ['combat', 'patrol', 'respawn'],
      update: (_ctx, dt) => {
        this.lostTargetTimer -= dt;
        if (this.lostTargetTimer <= 0) {
          this.fsm.transition('patrol', this);
        }
      },
    });

    this.fsm.register('combat', {
      canExitTo: ['seek', 'patrol', 'respawn'],
      update: (_ctx, dt) => {
        this.fireCooldown -= dt;
        this.lostTargetTimer -= dt;
        if (this.lostTargetTimer <= 0) {
          this.fsm.transition('patrol', this);
        }
      },
    });

    this.fsm.register('capture', {
      canExitTo: ['patrol', 'seek', 'respawn'],
      enter: () => {
        // 走向最近的未满/中立据点
        const target = this.findCaptureTarget();
        if (target) {
          this.captureTarget = vec3(target.pos.x, target.pos.y, target.pos.z);
          this.path = this.navmesh.findPath(this.pos, this.captureTarget);
          this.pathIndex = 0;
        }
      },
      update: (_ctx, _dt) => {
        // 到达据点附近后驻留（占点进度由 control-point 范围判定驱动）
        if (this.captureTarget) {
          const dx = this.pos.x - this.captureTarget.x;
          const dz = this.pos.z - this.captureTarget.z;
          if (Math.hypot(dx, dz) < 2) {
            this.path = [];
            this.pathIndex = 0;
          }
        }
      },
    });

    this.fsm.register('respawn', {
      canExitTo: ['patrol'],
      enter: () => { this.alive = false; },
      update: () => {},
    });
  }

  /** 决策：更新感知与状态转移（由调度器按轮次调用） */
  decide(dt: number, playerPos?: Vec3): void {
    if (!this.alive) return;

    if (playerPos) this.targetPlayerPos = vec3(playerPos.x, playerPos.y, playerPos.z);

    // 感知：敌方 Bot 检查是否看到玩家
    if (this.team === 'red' && this.targetPlayerPos) {
      const seen = canSee(this.hash, this.pos, this.yaw, this.targetPlayerPos);
      if (seen) {
        this.lostTargetTimer = LOST_TARGET_TIMEOUT;
        if (this.fsm.current === 'patrol' || this.fsm.current === 'capture') {
          this.fsm.transition('seek', this);
        } else if (this.fsm.current === 'seek') {
          // 接近到射程内进入交战（简化：有视线即交战）
          this.fsm.transition('combat', this);
        }
      } else {
        this.lostTargetTimer -= dt;
        // 未感知到玩家且空闲 → 走向据点占点
        if (this.fsm.current === 'patrol' && this.findCaptureTarget()) {
          this.fsm.transition('capture', this);
        }
      }
    } else if (this.fsm.current === 'patrol' && this.findCaptureTarget()) {
      // 队友 Bot（blue）：巡逻 → 占点
      this.fsm.transition('capture', this);
    }

    // 队友 Bot 不交战，仅巡逻/占点
    this.fsm.update(this, dt);
  }

  /** 寻找最近的未满据点（非本队占领或进度未满） */
  private findCaptureTarget(): ControlPoint | null {
    let best: ControlPoint | null = null;
    let bestDist = Infinity;
    for (const cp of this.controlPoints) {
      // 已方完全占领且进度满 → 无需占
      if (cp.owner === this.team && cp.progress >= 100) continue;
      const dist = Math.hypot(cp.pos.x - this.pos.x, cp.pos.z - this.pos.z);
      if (dist < bestDist) { bestDist = dist; best = cp; }
    }
    return best;
  }

  /** 在交战状态下向玩家开火（返回是否命中） */
  fireAtPlayer(dt: number, targetPos: Vec3): boolean {
    if (!this.alive || this.team !== 'red') return false;
    this.fireCooldown -= dt;
    if (this.fireCooldown > 0) return false;
    const dx = targetPos.x - this.pos.x;
    const dz = targetPos.z - this.pos.z;
    this.yaw = Math.atan2(dx, dz);
    this.fireCooldown = 1 / 10; // 步枪射速
    // 简化：命中判定交给上层（GameCore 用 raycast 结算）
    return true;
  }

  /** 行动：沿路径移动（每帧） */
  act(dt: number): void {
    if (!this.alive) return;
    if (this.path.length === 0 || this.pathIndex >= this.path.length) return;
    const target = this.path[this.pathIndex];
    const dx = target.x - this.pos.x;
    const dz = target.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.5) {
      this.pathIndex++;
      return;
    }
    const speed = 3;
    const vx = (dx / dist) * speed;
    const vz = (dz / dist) * speed;
    moveCapsule(this.hash, this.pos, { x: vx, y: 0, z: vz }, dt, PLAYER_RADIUS, PLAYER_HEIGHT);
    this.yaw = Math.atan2(dx, dz);
  }

  /** 死亡回调（装配层挂接，用于 match.onKill） */
  onDeath: ((killerTeam: 'blue' | 'red') => void) | null = null;

  takeDamage(amount: number): void {
    if (!this.alive) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.fsm.transition('respawn', this);
      this.onDeath?.('blue'); // 默认由玩家（blue）击杀
    }
  }

  respawn(spawnPos: Vec3): void {
    this.pos = vec3(spawnPos.x, spawnPos.y, spawnPos.z);
    this.hp = 100;
    this.armor = 100;
    this.alive = true;
    this.fsm.current = 'patrol';
    this.path = [];
    this.pathIndex = 0;
  }

  private randomReachablePoint(): Vec3 {
    // 在 400m 地图范围内随机取点
    const x = (this.rng() - 0.5) * 380;
    const z = (this.rng() - 0.5) * 380;
    return vec3(x, 0, z);
  }
}
