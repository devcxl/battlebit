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
});
