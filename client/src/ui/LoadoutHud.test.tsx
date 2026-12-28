import { render, screen } from '@testing-library/react';
import { BattleHud } from './BattleHud';
import type { GameSessionDebug } from '../net/game-client';

function baseDebug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 100,
    lastProcessedSeq: 5,
    nextSeq: 6,
    pendingInputs: 1,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 20,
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
        health: 125,
        armor: 50,
        dead: false,
        ammo: 100,
        reserve: 300,
        weaponNumericId: 126,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    loadout: {
      accepted: true,
      reason: '',
      classId: 'support',
      primary: 'm249',
      secondary: 'm9',
      gadget: 'heavy_ammo_kit',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 125,
      moveSpeedMultiplier: 0.92,
      damageReduction: 0.14,
      isCaptain: true,
      playerId: 1,
      applied: true,
      attachments: '',
    },
    feed: [],
    roomId: 'room-1',
    ...overrides,
  };
}

describe('HUD class and captain identity', () => {
  it('displays class badge, captain marker, bandages and scaled vitals', () => {
    render(<BattleHud debug={baseDebug()} />);
    expect(screen.getByTestId('hud-class')).toHaveAttribute('data-class-id', 'support');
    expect(screen.getByTestId('hud-class')).toHaveAttribute('data-captain', 'true');
    expect(screen.getByTestId('hud-class-label')).toHaveTextContent('支援兵');
    expect(screen.getByTestId('hud-captain')).toHaveTextContent('房间队长');
    expect(screen.getByTestId('hud-bandages')).toHaveTextContent('绷带 6');
    expect(screen.getByTestId('hud-health-bar')).toHaveStyle({ width: '100%' });
    expect(screen.getByTestId('hud-armor-bar')).toHaveStyle({ width: '100%' });
  });

  it('shows pending loadout state and omits captain marker for squad members', () => {
    const d = baseDebug();
    d.loadout = {
      ...d.loadout!,
      classId: 'medic',
      isCaptain: false,
      applied: false,
      bandages: 20,
      maxArmor: 30,
      maxHealth: 100,
    };
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('hud-class-label')).toHaveTextContent('医疗兵');
    expect(screen.queryByTestId('hud-captain')).not.toBeInTheDocument();
    expect(screen.getByTestId('hud-bandages')).toHaveTextContent('绷带 20');
    expect(screen.getByTestId('hud-loadout-pending')).toHaveTextContent('下次重生生效');
  });
});
