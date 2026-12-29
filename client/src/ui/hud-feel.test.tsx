import { render, screen } from '@testing-library/react';
import { BattleHud } from './BattleHud';
import { buildCrosshair } from './hud-model';
import type { GameSessionDebug } from '../net/game-client';
import type { CombatEffectsState } from '../combat/effects';
import { getWeaponById } from '../combat/weapons';

function baseCombat(): CombatEffectsState {
  return {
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
      armor: 0,
      dead: false,
      ammo: 30,
      reserve: 120,
      weaponNumericId: 110,
      reloading: false,
      switching: false,
      ads: false,
      kills: 0,
      deaths: 0,
    },
  };
}

function debugWith(combat: CombatEffectsState): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 1,
    lastProcessedSeq: 1,
    nextSeq: 2,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 10,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat,
    match: null,
    feed: [],
    roomId: 'room',
  };
}

describe('HUD crosshair dynamic spread & damage direction (#154)', () => {
  it('uses dynamic feel spread for crosshair gap and matches baseline at rest', () => {
    const weapon = getWeaponById('m4a1')!;
    const rest = baseCombat();
    const base = buildCrosshair(rest, weapon);
    expect(base.gapPx).toBe(Math.round(11 + weapon.spread.hip * 500));

    const moving = baseCombat();
    moving.feel = {
      spreadRad: weapon.spread.hip * 1.8,
      ads: false,
      bloomRad: 0,
      shotIndex: 0,
      aimOffsetPitch: 0,
      aimOffsetYaw: 0,
      cameraKickPitch: 0,
      cameraKickYaw: 0,
    };
    const expanded = buildCrosshair(moving, weapon);
    expect(expanded.gapPx).toBeGreaterThan(base.gapPx);

    const ads = baseCombat();
    ads.feel = { ...moving.feel, spreadRad: weapon.spread.ads, ads: true };
    const adsCross = buildCrosshair(ads, weapon);
    expect(adsCross.gapPx).toBe(Math.round(5 + weapon.spread.ads * 500));
    expect(adsCross.gapPx).toBeLessThan(base.gapPx);
  });

  it('renders damage direction red arc and edge vignette without obstructing center crosshair', () => {
    const combat = baseCombat();
    combat.feel = {
      spreadRad: 0.012,
      ads: false,
      bloomRad: 0,
      shotIndex: 0,
      aimOffsetPitch: 0,
      aimOffsetYaw: 0,
      cameraKickPitch: 0,
      cameraKickYaw: 0,
    };
    combat.damageFlash = 0.1;
    combat.damageDirection = { angleDeg: 90, ttl: 1, maxTtl: 1 };
    render(<BattleHud debug={debugWith(combat)} />);
    const arc = screen.getByTestId('hud-damage-arc');
    expect(arc).toHaveAttribute('data-angle', '90');
    expect(arc.getAttribute('style')).toContain('rotate(90deg)');
    const vignette = screen.getByTestId('hud-damage-vignette');
    expect(vignette).toBeInTheDocument();
    // 准星本体仍在（中心不被遮挡，新增元素 pointer-events: none）。
    expect(screen.getByTestId('hud-crosshair')).toBeInTheDocument();
  });

  it('hides damage arc when feedback expired', () => {
    const combat = baseCombat();
    combat.damageDirection = { angleDeg: 180, ttl: 0, maxTtl: 1 };
    render(<BattleHud debug={debugWith(combat)} />);
    expect(screen.queryByTestId('hud-damage-arc')).not.toBeInTheDocument();
  });
});
