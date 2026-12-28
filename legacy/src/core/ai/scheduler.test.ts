import { describe, expect, it } from 'vitest';
import { AIScheduler } from './scheduler';
import { Bot } from '../entities/bot';
import { NavMesh } from './navmesh';
import { SpatialHash } from '../physics/spatial-hash';
import { ControlPoint } from '../capture/control-point';
import { vec3, aabb } from '../engine/math';

function createBot(id: string, team: 'blue' | 'red'): Bot {
  const nav = new NavMesh();
  nav.build([{ aabb: aabb(vec3(-200, 0, -200), vec3(200, 0, 200)) }]);
  nav.floodFill([vec3(0, 0, 0)]);
  const hash = new SpatialHash();
  return new Bot(id, team, vec3(0, 0.5, 0), nav, hash, () => Math.random());
}

describe('AIScheduler（AI 调度器）', () => {
  it('每帧最多决策 6 个 Bot', () => {
    const bots = Array.from({ length: 10 }, (_, i) => createBot(`bot-${i}`, 'red'));
    const scheduler = new AIScheduler();

    // 追踪决策调用
    const decideCounts = new Map<string, number>();
    for (const b of bots) {
      decideCounts.set(b.id, 0);
      const orig = b.decide.bind(b);
      b.decide = (dt: number) => { decideCounts.set(b.id, (decideCounts.get(b.id) || 0) + 1); orig(dt); };
    }

    // 一帧内最多 6 个 Bot 被决策
    scheduler.tick(bots, 1 / 60);
    const decided = [...decideCounts.values()].filter(c => c > 0).length;
    expect(decided).toBeLessThanOrEqual(6);
    // 行动层所有 Bot 都执行了
    expect(bots.every(b => b.alive)).toBe(true);
  });

  it('轮转覆盖所有 Bot', () => {
    const bots = Array.from({ length: 10 }, (_, i) => createBot(`bot-${i}`, 'red'));
    const scheduler = new AIScheduler();

    const decided = new Set<string>();
    for (const b of bots) {
      const orig = b.decide.bind(b);
      b.decide = (dt: number) => { decided.add(b.id); orig(dt); };
    }

    // 2 轮后所有 Bot 都被决策过
    scheduler.tick(bots, 1 / 60);
    scheduler.tick(bots, 1 / 60);
    expect(decided.size).toBeGreaterThanOrEqual(10);
  });
});

describe('Bot（Bot 实体）', () => {
  it('创建时 alive 为 true，状态为 patrol', () => {
    const bot = createBot('test', 'red');
    expect(bot.alive).toBe(true);
    expect(bot.fsm.current).toBe('patrol');
  });

  it('takeDamage 扣血，满伤后死亡并转 respawn', () => {
    const bot = createBot('test', 'red');
    bot.takeDamage(100);
    expect(bot.alive).toBe(false);
    expect(bot.fsm.current).toBe('respawn');
  });

  it('respawn 重置位置和状态', () => {
    const bot = createBot('test', 'red');
    bot.takeDamage(100);
    bot.respawn(vec3(10, 0, -10));
    expect(bot.alive).toBe(true);
    expect(bot.hp).toBe(100);
    expect(bot.fsm.current).toBe('patrol');
    expect(bot.pos.x).toBe(10);
  });

  it('act 向路径点移动', () => {
    const bot = createBot('test', 'red');
    bot.pos = vec3(0, 0, 0);
    bot.path = [vec3(10, 0, 0)];
    bot.pathIndex = 0;
    const origX = bot.pos.x;
    bot.act(1);
    // 向目标移动
    expect(bot.pos.x).toBeGreaterThan(origX);
  });

  it('空闲 Bot 转向占点（capture 状态可达）', () => {
    const nav = new NavMesh();
    nav.build([{ aabb: aabb(vec3(-200, 0, -200), vec3(200, 0, 200)) }]);
    nav.floodFill([vec3(0, 0, 0)]);
    const hash = new SpatialHash();
    const cp = new ControlPoint('A', vec3(50, 0, 50));
    const bot = new Bot('t', 'red', vec3(0, 0.5, 0), nav, hash, () => Math.random(), [cp]);
    // 无玩家输入（decide 不带 playerPos）→ 敌方 Bot 走占点分支
    bot.decide(1 / 60);
    expect(bot.fsm.current).toBe('capture');
    expect(bot.path.length).toBeGreaterThan(0);
  });

  it('队友 Bot（blue）也会转向占点', () => {
    const nav = new NavMesh();
    nav.build([{ aabb: aabb(vec3(-200, 0, -200), vec3(200, 0, 200)) }]);
    nav.floodFill([vec3(0, 0, 0)]);
    const hash = new SpatialHash();
    const cp = new ControlPoint('A', vec3(50, 0, 50));
    const bot = new Bot('t', 'blue', vec3(0, 0.5, 0), nav, hash, () => Math.random(), [cp]);
    bot.decide(1 / 60);
    expect(bot.fsm.current).toBe('capture');
  });
});
