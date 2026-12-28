import { render, screen } from '@testing-library/react';
import { NetPanel } from './NetPanel';
import type { GameSessionDebug } from '../net/game-client';

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 50,
    lastProcessedSeq: 3,
    nextSeq: 4,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 1, y: 2, z: 3 },
    authoritativePos: { x: 1, y: 2, z: 3 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 12,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat: {
      recoilPitch: 0,
      recoilYaw: 0,
      muzzleFlash: 0,
      hitMarker: 0,
      hitHeadshot: false,
      hitKilled: false,
      damageFlash: 0,
      tracers: [],
      decalCapacity: 32,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 100,
        armor: 100,
        dead: false,
        ammo: 30,
        reserve: 120,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    loadout: {
      playerId: 1,
      classId: 'assault',
      maxHealth: 100,
      maxArmor: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.5,
      bandages: 6,
      isCaptain: true,
      applied: true,
      accepted: true,
      reason: '',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      attachments: '',
      effectiveStats: '',
    },
    feed: [],
    roomId: 'room-1',
    mapId: 'saltline-2km',
    queued: false,
    queuePosition: 0,
    ...overrides,
  };
}

describe('NetPanel', () => {
  it('stays hidden by default and exposes read-only session diagnostics', () => {
    render(<NetPanel debug={debug()} visible={false} />);
    const panel = screen.getByTestId('net-panel');
    expect(panel).toHaveAttribute('hidden');
    expect(panel).toHaveAttribute('data-debug-visible', 'false');
    expect(screen.getByTestId('net-status')).toHaveTextContent('connected');
    expect(screen.getByTestId('net-map')).toHaveTextContent('saltline-2km');
    // 区分房间队长与小队队长语义
    expect(screen.getByTestId('net-loadout')).toHaveTextContent('房间队长');
  });

  it('shows queue state and loadout rejection details when visible', () => {
    render(
      <NetPanel
        visible
        debug={debug({
          status: 'connecting',
          queued: true,
          queuePosition: 3,
          loadout: {
            ...debug().loadout!,
            accepted: false,
            reason: 'attachment_not_compatible',
          },
        })}
      />,
    );
    expect(screen.getByTestId('net-panel')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('net-queue')).toHaveTextContent('第 3 位');
    expect(screen.getByTestId('loadout-rejection')).toHaveTextContent('配装被拒绝');
  });
});
