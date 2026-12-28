import { describe, expect, it } from 'vitest';
import { ControlPoint, type UnitLike } from './control-point';
import { vec3 } from '../engine/math';

function makeUnit(team: 'blue' | 'red', x: number, z: number): UnitLike {
  return { team, pos: vec3(x, 0, z), alive: true };
}

describe('ControlPoint（据点占领）', () => {
  it('初始状态无归属，进度为 0', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    expect(cp.owner).toBeNull();
    expect(cp.progress).toBe(0);
  });

  it('单方在场推进进度', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    const blue = makeUnit('blue', 0, 0);
    cp.update([blue], 1); // 1s
    expect(cp.progress).toBeGreaterThan(0);
  });

  it('双方在场时进度冻结', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    cp.update([makeUnit('blue', 0, 0)], 1);
    const before = cp.progress;
    cp.update([makeUnit('blue', 0, 0), makeUnit('red', 0, 0)], 1);
    expect(cp.progress).toBe(before); // 冻结
  });

  it('进度满后切换归属', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    const blue = makeUnit('blue', 0, 0);
    // 快速推进
    for (let i = 0; i < 10; i++) cp.update([blue], 1);
    expect(cp.progress).toBe(100);
    expect(cp.owner).toBe('blue');
  });

  it('已有归属时敌方推进先回退再反转', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    // 蓝方先占领
    for (let i = 0; i < 10; i++) cp.update([makeUnit('blue', 0, 0)], 1);
    expect(cp.owner).toBe('blue');

    // 红方推进
    for (let i = 0; i < 10; i++) cp.update([makeUnit('red', 0, 0)], 1);
    expect(cp.owner).toBe('red');
  });

  it('死亡单位不参与占领', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0));
    const dead: UnitLike = { team: 'blue', pos: vec3(0, 0, 0), alive: false };
    cp.update([dead], 5);
    expect(cp.progress).toBe(0);
  });

  it('范围外的单位不参与', () => {
    const cp = new ControlPoint('A', vec3(0, 0, 0), 5);
    const far = makeUnit('blue', 20, 0);
    cp.update([far], 5);
    expect(cp.progress).toBe(0);
  });
});
