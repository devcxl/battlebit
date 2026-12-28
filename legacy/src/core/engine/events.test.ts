import { describe, expect, it, vi } from 'vitest';
import { EventBus } from './events';

describe('EventBus（类型化事件总线）', () => {
  it('注册并触发事件，监听者收到正确载荷', () => {
    const bus = new EventBus();
    const spy = vi.fn();
    bus.on('damage', spy);
    bus.emit('damage', { amount: 34 });
    expect(spy).toHaveBeenCalledWith({ amount: 34 });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('多个监听者可同时响应同一事件', () => {
    const bus = new EventBus();
    const a = vi.fn();
    const b = vi.fn();
    bus.on('kill', a);
    bus.on('kill', b);
    bus.emit('kill', { victim: 'bot-1' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('解绑后不再触发', () => {
    const bus = new EventBus();
    const spy = vi.fn();
    bus.on('reload', spy);
    bus.off('reload', spy);
    bus.emit('reload', {});
    expect(spy).not.toHaveBeenCalled();
  });

  it('只解绑指定监听者，不影响其他监听者', () => {
    const bus = new EventBus();
    const a = vi.fn();
    const b = vi.fn();
    bus.on('step', a);
    bus.on('step', b);
    bus.off('step', a);
    bus.emit('step', { dt: 1 / 60 });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('emit 无监听者的事件不抛错', () => {
    const bus = new EventBus();
    expect(() => bus.emit('nonexistent', 42)).not.toThrow();
  });

  it('事件载荷按参数化类型传递（string/number/object）', () => {
    const bus = new EventBus();
    const numSpy = vi.fn<(n: number) => void>();
    const strSpy = vi.fn<(s: string) => void>();
    bus.on('score', numSpy);
    bus.on('message', strSpy);
    bus.emit('score', 100);
    bus.emit('message', 'victory');
    expect(numSpy).toHaveBeenCalledWith(100);
    expect(strSpy).toHaveBeenCalledWith('victory');
  });

  it('removeAll 清空所有事件', () => {
    const bus = new EventBus();
    const spy = vi.fn();
    bus.on('any', spy);
    bus.removeAll();
    bus.emit('any', {});
    expect(spy).not.toHaveBeenCalled();
  });
});
