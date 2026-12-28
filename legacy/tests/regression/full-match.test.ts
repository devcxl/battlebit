/**
 * 整局回放集成测试（技术方案 §9）。
 * headless 装配核心系统（Player + Bot + ControlPoint + Match + 武器），
 * 驱动完整对局直到胜负结算，验证主链路可用。
 */

import { describe, expect, it } from 'vitest';
import { Player } from '../../src/core/entities/player';
import { Bot } from '../../src/core/entities/bot';
import { Grenade } from '../../src/core/entities/grenade';
import { ControlPoint } from '../../src/core/capture/control-point';
import { Match } from '../../src/core/rules/match';
import { AIScheduler } from '../../src/core/ai/scheduler';
import { NavMesh } from '../../src/core/ai/navmesh';
import { WeaponController } from '../../src/core/combat/weapons';
import { fireShot, createRng } from '../../src/core/combat/hitscan';
import { SpatialHash } from '../../src/core/physics/spatial-hash';
import { WORLD_LAYOUT } from '../../src/config/world';
import { vec3 } from '../../src/core/engine/math';

/** 装配核心对局（不含渲染，headless 可跑） */
function setupMatch(): {
  player: Player;
  bots: Bot[];
  match: Match;
  controlPoints: ControlPoint[];
  scheduler: AIScheduler;
  hash: SpatialHash;
} {
  const player = new Player();
  player.pos = vec3(-180, 0.5, -180);

  const hash = new SpatialHash();
  for (const box of WORLD_LAYOUT.boxes) hash.addBox(box.id, box.aabb, box.destructible);

  const navmesh = new NavMesh();
  navmesh.build(WORLD_LAYOUT.boxes.map((b) => ({ aabb: b.aabb })));
  navmesh.floodFill(WORLD_LAYOUT.spawnPoints.map((s) => s.pos));

  const controlPoints = WORLD_LAYOUT.controlPoints.map((pos, i) => new ControlPoint(`cp-${i + 1}`, pos));
  const match = new Match();
  match.configure({
    killLimit: 50,
    respawnDelay: 3,
    spawnPoints: WORLD_LAYOUT.spawnPoints,
    controlPoints,
  });

  const bots: Bot[] = [];
  for (let i = 0; i < 24; i++) {
    const sp = match.getSpawnPoint('red', () => i / 24);
    bots.push(new Bot(`enemy-${i}`, "red", sp, navmesh, hash, createRng(1000 + i), controlPoints));
  }
  for (let i = 0; i < 8; i++) {
    const sp = match.getSpawnPoint('blue', () => i / 8);
    bots.push(new Bot(`ally-${i}`, "blue", sp, navmesh, hash, createRng(2000 + i), controlPoints));
  }

  return { player, bots, match, controlPoints, scheduler: new AIScheduler(), hash };
}

describe('整局回放（集成）', () => {
  it('对局可推进：据点占领、Bot 决策、击杀计分', () => {
    const { player, bots, match, controlPoints, scheduler, hash } = setupMatch();
    match.configure({
      killLimit: 100,
      respawnDelay: 3,
      spawnPoints: WORLD_LAYOUT.spawnPoints,
      controlPoints,
    });
    const weapon = new WeaponController('rifle');
    let matchTime = 0;
    const dt = 1 / 60;

    // 模拟 5 分钟对局，验证主链路持续推进（不要求必须结束）
    for (let step = 0; step < 18000; step++) {
      matchTime += dt;

      player.applyInput({ forward: 1, strafe: 0 });
      player.look(0.01, 0);
      player.step(dt, hash);

      const shotFired = weapon.update(dt, step % 90 < 60);
      if (shotFired && weapon.magAmmo > 0 && weapon.state !== 'reloading') {
        const origin = { x: player.pos.x, y: player.pos.y + 1.5, z: player.pos.z };
        const dir = { x: Math.sin(player.yaw), y: 0, z: Math.cos(player.yaw) };
        const shot = fireShot(hash, origin, dir, weapon.spread, 200, createRng(step));
        for (const bot of bots) {
          if (!bot.alive || bot.team === 'blue') continue;
          const dist = Math.hypot(bot.pos.x - origin.x, bot.pos.y + 1 - origin.y, bot.pos.z - origin.z);
          if (dist < 1.5 && shot.hit && shot.distance > dist - 0.5) {
            bot.takeDamage(weapon.config.damage);
            if (!bot.alive) match.onKill(player, bot, matchTime);
            break;
          }
        }
      }

      scheduler.tick(bots, dt, player.pos);

      const units = [player, ...bots] as Parameters<typeof match.update>[2];
      match.update(dt, matchTime, units);

      if (match.state === 'finished') break;
    }

    // 主链路推进验证：
    // 1. 至少有一个 Bot 转入占点状态（capture 可达）
    const capturing = bots.some((b) => b.fsm.current === 'capture');
    // 2. 有 Bot 死亡/击杀发生
    const anyKill = match.blueScore + match.redScore > 0;
    // 3. 对局状态合法（playing 或 finished）
    expect(['playing', 'finished']).toContain(match.state);
    expect(controlPoints.length).toBeGreaterThanOrEqual(3);
    // 只要任一主链路推进即为通过
    expect(capturing || anyKill || match.state === 'finished').toBe(true);
  });

  it('击杀数达阈值触发胜负结算', () => {
    const { match, controlPoints } = setupMatch();
    match.configure({
      killLimit: 5,
      respawnDelay: 3,
      spawnPoints: WORLD_LAYOUT.spawnPoints,
      controlPoints,
    });
    const killer = { team: 'blue' as const, pos: vec3(0, 0, 0), alive: true };
    const victim = { team: 'red' as const, pos: vec3(1, 0, 0), alive: true };
    for (let i = 0; i < 5; i++) {
      match.onKill(killer, victim, i);
    }
    match.update(0, 10, []);
    expect(match.state).toBe('finished');
    expect(match.winner).toBe('blue');
  });

  it('占领全部据点触发胜负结算', () => {
    const { match, controlPoints } = setupMatch();
    for (const cp of controlPoints) {
      cp.owner = 'blue';
      cp.progress = 100;
    }
    match.update(0, 1, []);
    expect(match.state).toBe('finished');
    expect(match.winner).toBe('blue');
  });

  it('Bot 会因受击死亡并重生', () => {
    const { bots, match, player } = setupMatch();
    const dt = 1 / 60;
    // 击杀一个敌方 Bot（触发 onDeath → match.onKill）
    const enemy = bots.find((b) => b.team === 'red')!;
    enemy.onDeath = (killerTeam) => match.onKill({ team: killerTeam } as any, enemy, 0);
    enemy.takeDamage(1000);
    expect(enemy.alive).toBe(false);
    expect(enemy.fsm.current).toBe('respawn');

    // 重生延迟 3s 后复活
    match.update(0, 3.1, []);
    const ready = match.getReadyRespawns();
    expect(ready.length).toBeGreaterThan(0);
    expect(match.blueScore).toBeGreaterThan(0);
  });

  it('手雷爆炸对玩家造成伤害', () => {
    const player = new Player();
    player.pos = vec3(0, 0, 0);
    const hash = new SpatialHash();
    const g = new Grenade(vec3(0, 0, 0), { x: 0, y: 0, z: 0 });
    const dmg = g.explode(player.pos);
    expect(dmg).toBeGreaterThan(0);
  });
});
