import { fireEvent, render, screen } from '@testing-library/react';
import { ReconHud } from './ReconHud';
import type { GameSessionDebug } from '../net/game-client';
import type { ReconState } from '../protocol';

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 7,
    serverTick: 100,
    lastProcessedSeq: 1,
    nextSeq: 2,
    pendingInputs: 0,
    predictedPos: null,
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: null,
    predictedYaw: 0,
    grounded: true,
    latencyMs: 10,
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
      classId: 'recon',
      primary: 'm200',
      secondary: 'm9',
      gadget: 'air_drone',
      armor: 'light',
      bandages: 5,
      maxArmor: 15,
      maxHealth: 90,
      moveSpeedMultiplier: 1.03,
      damageReduction: 0.03,
      isCaptain: false,
      playerId: 7,
      applied: true,
      attachments: '',
    },
    ...overrides,
  };
}

function state(partial: Partial<ReconState> = {}): ReconState {
  return {
    accepted: true,
    reason: '',
    classId: 'recon',
    droneActive: false,
    droneId: 0,
    droneX: 0,
    droneY: 0,
    droneZ: 0,
    droneYaw: 0,
    droneHealth: 0,
    droneMaxHealth: 0,
    droneExpireMs: 0,
    droneCooldown: 0,
    droneUses: 2,
    droneMaxUses: 2,
    droneMaxActive: 1,
    droneScanRadius: 22,
    droneScanEnabled: true,
    droneDetonateEnabled: true,
    droneAutoMark: true,
    detected: [],
    markerBonus: true,
    markerTtlMultiplier: 1.5,
    markerCooldownMultiplier: 0.5,
    markerMaxPerPlayer: 6,
    markerRangeMultiplier: 1.5,
    drones: [],
    ...partial,
  };
}

describe('ReconHud', () => {
  it('deploys, controls, detonates and recalls via buttons', () => {
    const onDeploy = vi.fn();
    const onDetonate = vi.fn();
    const onRecall = vi.fn();
    const onControl = vi.fn();
    const { rerender } = render(
      <ReconHud
        debug={debug({ recon: state() })}
        onDeploy={onDeploy}
        onDetonate={onDetonate}
        onRecall={onRecall}
        onControl={onControl}
      />,
    );
    expect(screen.getByTestId('recon-drone').textContent).toContain('未部署');
    expect(screen.getByTestId('recon-btn-detonate')).toBeDisabled();
    expect(screen.getByTestId('recon-btn-recall')).toBeDisabled();
    expect(screen.getByTestId('recon-marker-bonus').textContent).toContain('已生效');
    fireEvent.click(screen.getByTestId('recon-btn-deploy'));
    expect(onDeploy).toHaveBeenCalledTimes(1);

    rerender(
      <ReconHud
        debug={debug({
          recon: state({
            droneActive: true,
            droneId: 4,
            droneHealth: 60,
            droneMaxHealth: 60,
            droneExpireMs: 20000,
            detected: [
              { playerId: 9, team: 2, posX: 1, posY: 0, posZ: -4, distance: 8.5, lastSeenTick: 100 },
            ],
            drones: [],
          }),
          reconNotice: '无人机操作被拒绝：冷却中',
        })}
        onDeploy={onDeploy}
        onDetonate={onDetonate}
        onRecall={onRecall}
        onControl={onControl}
      />,
    );
    expect(screen.getByTestId('recon-drone').textContent).toContain('飞行中');
    expect(screen.getByTestId('recon-detected-9').textContent).toContain('8.5m');
    expect(screen.getByTestId('recon-notice').textContent).toContain('冷却');
    fireEvent.click(screen.getByTestId('recon-ctrl-forward'));
    expect(onControl).toHaveBeenCalledWith(0, -1, 0);
    fireEvent.click(screen.getByTestId('recon-ctrl-up'));
    expect(onControl).toHaveBeenCalledWith(0, 0, 1);
    fireEvent.click(screen.getByTestId('recon-btn-detonate'));
    fireEvent.click(screen.getByTestId('recon-btn-recall'));
    expect(onDetonate).toHaveBeenCalledTimes(1);
    expect(onRecall).toHaveBeenCalledTimes(1);
  });

  it('disables deploy for non-recon and shows cooldown', () => {
    render(
      <ReconHud
        debug={debug({
          loadout: { ...debug().loadout!, classId: 'assault', gadget: 'sledge_hammer' },
          recon: state({ droneCooldown: 3.2, markerBonus: false }),
        })}
      />,
    );
    expect(screen.getByTestId('recon-btn-deploy')).toBeDisabled();
    expect(screen.getByTestId('recon-drone').textContent).toContain('3.2s');
    expect(screen.getByTestId('recon-marker-bonus').textContent).toContain('未生效');
  });
});
