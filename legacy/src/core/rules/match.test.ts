import { describe, expect, it } from 'vitest';
import { Match } from './match';
import { ControlPoint, type UnitLike } from '../capture/control-point';
import { vec3 } from '../engine/math';

function setup(): { match: Match; cps: ControlPoint[] } {
  const cps = [
    new ControlPoint('A', vec3(0, 0, 0)),
    new ControlPoint('B', vec3(80, 0, 60)),
    new ControlPoint('C', vec3(-80, 0, -50)),
  ];
  const match = new Match();
  match.configure({
    killLimit: 25,
    respawnDelay: 3,
    spawnPoints: [
      { team: 'blue', pos: vec3(-180, 0, -180) },
      { team: 'red', pos: vec3(180, 0, 180) },
    ],
    controlPoints: cps,
  });
  return { match, cps };
}

describe('Match（对局规则）', () => {
  it('初始状态为 playing', () => {
    const { match } = setup();
    expect(match.state).toBe('playing');
  });

  it('击杀增加计分', () => {
    const { match } = setup();
    const killer: UnitLike = { team: 'blue', pos: vec3(0, 0, 0), alive: true };
    const victim: UnitLike = { team: 'red', pos: vec3(1, 0, 0), alive: true };
    match.onKill(killer, victim, 0);
    expect(match.blueScore).toBe(1);
    expect(match.redScore).toBe(0);
  });

  it('击杀数达阈值获胜', () => {
    const { match } = setup();
    const killer: UnitLike = { team: 'blue', pos: vec3(0, 0, 0), alive: true };
    const victim: UnitLike = { team: 'red', pos: vec3(1, 0, 0), alive: true };
    for (let i = 0; i < 25; i++) {
      match.onKill(killer, victim, i);
    }
    // 需要调用 update 触发胜负判定
    match.update(0, 30, []);
    expect(match.state).toBe('finished');
    expect(match.winner).toBe('blue');
  });

  it('占领全部据点获胜', () => {
    const { match, cps } = setup();
    for (const cp of cps) {
      cp.owner = 'blue';
      cp.progress = 100;
    }
    match.update(1 / 60, 1, []);
    expect(match.state).toBe('finished');
    expect(match.winner).toBe('blue');
  });

  it('重生延迟 3 秒后产出复活条目', () => {
    const { match } = setup();
    const killer: UnitLike = { team: 'blue', pos: vec3(0, 0, 0), alive: true };
    const victim: UnitLike = { team: 'red', pos: vec3(1, 0, 0), alive: true };
    match.onKill(killer, victim, 0);

    // 2s 内不应该复活
    match.update(0, 2, []);
    expect(match.getReadyRespawns()).toHaveLength(0);

    // 3s 后可以复活
    match.update(0, 3.1, []);
    const ready = match.getReadyRespawns();
    expect(ready.length).toBe(1);
    expect(ready[0].team).toBe('red');
  });

  it('getSpawnPoint 返回本队出生点', () => {
    const { match } = setup();
    const pos = match.getSpawnPoint('blue', () => 0);
    expect(pos.x).toBe(-180);
    expect(pos.z).toBe(-180);
  });

  it('reset 清空所有状态', () => {
    const { match } = setup();
    match.onKill(
      { team: 'blue', pos: vec3(0, 0, 0), alive: true },
      { team: 'red', pos: vec3(1, 0, 0), alive: true },
      0,
    );
    match.reset();
    expect(match.blueScore).toBe(0);
    expect(match.state).toBe('playing');
    expect(match.winner).toBeNull();
  });
});
