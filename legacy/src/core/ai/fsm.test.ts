import { describe, expect, it } from 'vitest';
import { FSM } from './fsm';

describe('FSM（有限状态机）', () => {
  it('初始状态正确', () => {
    const fsm = new FSM<{ x: number }>('idle');
    fsm.register('idle', { update: () => {}, canExitTo: ['run'] });
    expect(fsm.current).toBe('idle');
  });

  it('合法转移成功，并调用 enter/exit', () => {
    const calls: string[] = [];
    const ctx = { x: 0 };
    const fsm = new FSM<typeof ctx>('idle');
    fsm.register('idle', {
      canExitTo: ['run'],
      exit: () => calls.push('exit-idle'),
      update: () => {},
    });
    fsm.register('run', {
      canExitTo: [],
      enter: () => calls.push('enter-run'),
      update: () => {},
    });

    expect(fsm.transition('run', ctx)).toBe(true);
    expect(fsm.current).toBe('run');
    expect(calls).toEqual(['exit-idle', 'enter-run']);
  });

  it('非法转移（不在 canExitTo）失败', () => {
    const fsm = new FSM<{}>('patrol');
    fsm.register('patrol', { canExitTo: ['combat'], update: () => {} });
    fsm.register('seek', { canExitTo: [], update: () => {} });
    expect(fsm.transition('seek', {})).toBe(false);
    expect(fsm.current).toBe('patrol');
  });

  it('update 调用当前状态的回调', () => {
    let updated = false;
    const ctx = { val: 0 };
    const fsm = new FSM<typeof ctx>('a');
    fsm.register('a', {
      canExitTo: [],
      update: (c, dt) => { updated = true; c.val += dt; },
    });
    fsm.update(ctx, 0.5);
    expect(updated).toBe(true);
    expect(ctx.val).toBe(0.5);
  });

  it('任意状态均可转移至 respawn（通过覆盖 canExitTo）', () => {
    const fsm = new FSM<{}>('patrol');
    fsm.register('patrol', { canExitTo: ['combat', 'respawn'], update: () => {} });
    fsm.register('combat', { canExitTo: ['patrol', 'respawn'], update: () => {} });
    fsm.register('respawn', { canExitTo: ['patrol'], update: () => {} });

    fsm.transition('combat', {});
    expect(fsm.current).toBe('combat');
    fsm.transition('respawn', {});
    expect(fsm.current).toBe('respawn');
  });
});
