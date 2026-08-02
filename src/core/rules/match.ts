/**
 * 对局规则（技术方案 §1）。
 * 计分、胜负判定、重生队列、击杀归属统计。
 */

import { Vec3, vec3 } from '../engine/math';
import { ControlPoint, UnitLike } from '../capture/control-point';

export interface RespawnEntry {
  entityId: string;
  team: 'blue' | 'red';
  readyAt: number;
}

export type MatchState = 'playing' | 'finished';

export class Match {
  state: MatchState = 'playing';
  winner: 'blue' | 'red' | null = null;
  blueScore = 0;
  redScore = 0;
  time = 0;
  kills = new Map<string, number>();

  private killLimit = 100;
  private respawnQueue: RespawnEntry[] = [];
  private respawnDelay = 3; // seconds
  private spawnPoints: { team: 'blue' | 'red'; pos: Vec3 }[] = [];
  private controlPoints: ControlPoint[] = [];

  configure(config: {
    killLimit: number;
    respawnDelay: number;
    spawnPoints: { team: 'blue' | 'red'; pos: Vec3 }[];
    controlPoints: ControlPoint[];
  }): void {
    this.killLimit = config.killLimit;
    this.respawnDelay = config.respawnDelay;
    this.spawnPoints = config.spawnPoints;
    this.controlPoints = config.controlPoints;
  }

  update(dt: number, time: number, units: UnitLike[]): void {
    if (this.state !== 'playing') return;
    this.time = time;

    // 据点占领
    for (const cp of this.controlPoints) {
      cp.update(units, dt);
    }

    // 重生
    this.processRespawns(time);

    // 胜负判定
    this.checkVictory();
  }

  /** 记录击杀并加入重生队列 */
  onKill(killer: UnitLike, victim: UnitLike, time: number): void {
    const killCount = (this.kills.get(killer.team === 'blue' ? 'blue' : 'red') ?? 0) + 1;
    if (killer.team === 'blue') this.blueScore++;
    else this.redScore++;

    // 重入队
    this.respawnQueue.push({
      entityId: `${victim.team}-${Date.now()}-${Math.random()}`,
      team: victim.team,
      readyAt: time + this.respawnDelay,
    });
  }

  /** 获取准备复活条目（调用后从队列移除） */
  getReadyRespawns(): { team: 'blue' | 'red' }[] {
    const ready: { team: 'blue' | 'red' }[] = [];
    this.respawnQueue = this.respawnQueue.filter((e) => {
      if (e.readyAt <= this.time) { ready.push({ team: e.team }); return false; }
      return true;
    });
    return ready;
  }

  /** 随机重生点（按队伍） */
  getSpawnPoint(team: 'blue' | 'red', rng: () => number): Vec3 {
    const pts = this.spawnPoints.filter((s) => s.team === team);
    if (pts.length === 0) return vec3(0, 0.5, 0);
    const idx = Math.floor(rng() * pts.length);
    return vec3(pts[idx].pos.x, pts[idx].pos.y, pts[idx].pos.z);
  }

  reset(): void {
    this.state = 'playing';
    this.winner = null;
    this.blueScore = 0;
    this.redScore = 0;
    this.time = 0;
    this.kills.clear();
    this.respawnQueue = [];
    for (const cp of this.controlPoints) cp.reset();
  }

  private processRespawns(_time: number): void {
    // 由 getReadyRespawns 消费
  }

  private checkVictory(): void {
    // 占点胜利
    const allCaptured = this.controlPoints.every((cp) => cp.owner === 'blue') ||
                        this.controlPoints.every((cp) => cp.owner === 'red');
    if (allCaptured) {
      this.state = 'finished';
      this.winner = this.controlPoints[0].owner!;
      return;
    }

    // 击杀达标
    if (this.blueScore >= this.killLimit) {
      this.state = 'finished'; this.winner = 'blue'; return;
    }
    if (this.redScore >= this.killLimit) {
      this.state = 'finished'; this.winner = 'red'; return;
    }
  }
}
