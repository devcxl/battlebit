import { describe, expect, it, vi } from 'vitest';
import type { Player } from '../core/entities/player';
import { InputBridge, type CombatCommands } from './input-bridge';

function createPlayer() {
  return {
    applyInput: vi.fn(),
    setSprint: vi.fn(),
    queueJump: vi.fn(),
    look: vi.fn(),
  } as unknown as Player;
}

function createCommands(): CombatCommands {
  return {
    setFireHeld: vi.fn(),
    reload: vi.fn(),
    switchWeapon: vi.fn(),
    setAds: vi.fn(),
    throwGrenade: vi.fn(),
    pause: vi.fn(),
    setPointerLocked: vi.fn(),
  };
}

describe('InputBridge 生命周期', () => {
  it('detach 后清空输入并推送停止射击与 ADS', () => {
    const player = createPlayer();
    const commands = createCommands();
    const canvas = document.createElement('canvas');
    const input = new InputBridge(player, commands, canvas);
    input.attach();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
    window.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    input.detach();
    input.update();

    expect(player.applyInput).toHaveBeenLastCalledWith({ forward: 0, strafe: 0 });
    expect(commands.setFireHeld).toHaveBeenLastCalledWith(false);
    expect(commands.setAds).toHaveBeenLastCalledWith(false);
  });

  it('窗口失焦后释放所有持续输入', () => {
    const player = createPlayer();
    const commands = createCommands();
    const canvas = document.createElement('canvas');
    const input = new InputBridge(player, commands, canvas);
    input.attach();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
    window.dispatchEvent(new Event('blur'));
    input.update();

    expect(player.applyInput).toHaveBeenLastCalledWith({ forward: 0, strafe: 0 });
    expect(commands.setFireHeld).toHaveBeenLastCalledWith(false);
    input.detach();
  });

  it('Esc 只触发一次暂停，忽略键盘自动重复', () => {
    const player = createPlayer();
    const commands = createCommands();
    const input = new InputBridge(player, commands, document.createElement('canvas'));
    input.attach();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', repeat: true }));

    expect(commands.pause).toHaveBeenCalledTimes(1);
    input.detach();
  });

  it('已锁定鼠标时失焦暂停且后续失锁事件不重复暂停', () => {
    const player = createPlayer();
    const commands = createCommands();
    const canvas = document.createElement('canvas');
    const input = new InputBridge(player, commands, canvas);
    input.attach();
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: canvas });
    document.dispatchEvent(new Event('pointerlockchange'));

    window.dispatchEvent(new Event('blur'));
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: null });
    document.dispatchEvent(new Event('pointerlockchange'));

    expect(commands.pause).toHaveBeenCalledTimes(1);
    input.detach();
  });
});
