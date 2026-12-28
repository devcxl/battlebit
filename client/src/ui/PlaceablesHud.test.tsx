import { fireEvent, render, screen } from '@testing-library/react';
import { PlaceablesHud } from './PlaceablesHud';
import type { GameSessionDebug } from '../net/game-client';
import { PlaceableStateValue, type PlaceablesState } from '../protocol';

function baseDebug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 7,
    serverTick: 100,
    lastProcessedSeq: 5,
    nextSeq: 6,
    pendingInputs: 0,
    predictedPos: null,
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: null,
    predictedYaw: 0,
    grounded: true,
    latencyMs: 20,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat: {} as GameSessionDebug['combat'],
    match: null,
    feed: [],
    roomId: 'room-1',
    loadout: {
      accepted: true,
      reason: '',
      classId: 'engineer',
      primary: 'scorpion_evo',
      secondary: 'm9',
      gadget: 'repair_tool',
      armor: 'standard',
      bandages: 6,
      maxArmor: 30,
      maxHealth: 100,
      moveSpeedMultiplier: 0.98,
      damageReduction: 0.07,
      isCaptain: false,
      playerId: 7,
      applied: true,
      attachments: '',
    },
    ...overrides,
  };
}

function stateWithC4(count: number): PlaceablesState {
  return {
    tick: 50,
    placeables: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      kind: 'c4',
      ownerId: 7,
      team: 1,
      posX: i,
      posY: 0,
      posZ: 0,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      yaw: 0,
      health: 20,
      maxHealth: 20,
      state: PlaceableStateValue.Active,
      repairing: false,
    })),
  };
}

describe('PlaceablesHud', () => {
  it('shows engineer permissions/counts and sends place/detonate callbacks', () => {
    const onPlace = vi.fn();
    const onSelect = vi.fn();
    const onDetonate = vi.fn();
    render(
      <PlaceablesHud
        debug={baseDebug({ placeables: stateWithC4(2), placeableSelection: 'c4' })}
        onPlace={onPlace}
        onSelect={onSelect}
        onDetonate={onDetonate}
      />,
    );
    expect(screen.getByTestId('placeables-c4-count').textContent).toBe('C4 2/6');
    expect(screen.getByTestId('placeables-mine-count').textContent).toContain('0/4');
    expect(screen.getByTestId('placeables-permissions').textContent).toContain('工事 无');
    expect(screen.getByTestId('placeable-btn-sandbag')).toBeDisabled();
    fireEvent.click(screen.getByTestId('placeable-btn-c4'));
    expect(onSelect).toHaveBeenCalledWith('c4');
    expect(onPlace).toHaveBeenCalledWith('c4');
    fireEvent.click(screen.getByTestId('placeable-btn-detonate'));
    expect(onDetonate).toHaveBeenCalledWith(0);
  });

  it('disables place when limit reached and shows repair/notice/list state', () => {
    const onRepairStart = vi.fn();
    const onRepairStop = vi.fn();
    render(
      <PlaceablesHud
        debug={baseDebug({
          loadout: { ...baseDebug().loadout!, classId: 'support' },
          placeables: stateWithC4(6),
          placeableRepairingTargetId: 9,
          placeableNotice: '操作被拒绝：已达个人数量上限',
        })}
        onRepairStart={onRepairStart}
        onRepairStop={onRepairStop}
      />,
    );
    expect(screen.getByTestId('placeable-btn-c4')).toBeDisabled();
    expect(screen.getByTestId('placeable-btn-sandbag')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('placeable-btn-repair'));
    expect(onRepairStart).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByTestId('placeable-btn-repair-stop'));
    expect(onRepairStop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('placeables-notice').textContent).toContain('上限');
    expect(screen.getByTestId('placeables-list').textContent).toContain('C4 炸药');
    expect(screen.getByTestId('placeable-item-1').textContent).toContain('HP 20/20');
  });
});
