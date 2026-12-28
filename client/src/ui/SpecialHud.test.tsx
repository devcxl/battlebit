import { fireEvent, render, screen } from '@testing-library/react';
import { SpecialHud } from './SpecialHud';
import type { GameSessionDebug } from '../net/game-client';
import type { SpecialState } from '../protocol';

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
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.12,
      isCaptain: false,
      playerId: 7,
      applied: true,
      attachments: '',
    },
    ...overrides,
  };
}

function specialState(partial: Partial<SpecialState> = {}): SpecialState {
  return {
    accepted: true,
    reason: '',
    classId: 'assault',
    gadget: 'sledge_hammer',
    shieldActive: false,
    shieldCooldown: 0,
    swingCooldown: 0,
    swingTool: 'sledge_hammer',
    grappleActive: false,
    grappleAnchorX: 0,
    grappleAnchorY: 0,
    grappleAnchorZ: 0,
    grappleCooldown: 0,
    grappleUses: 3,
    grappleMaxUses: 3,
    ammoKitKind: '',
    ammoKitUses: 0,
    ammoKitMaxUses: 0,
    ammoKitCooldown: 0,
    ammoKits: [],
    grenades: 2,
    maxGrenades: 2,
    explosives: 1,
    maxExplosives: 1,
    ammoReserve: 90,
    ...partial,
  };
}

describe('SpecialHud', () => {
  it('renders assault sledge actions and dispatches swing callback', () => {
    const onSwing = vi.fn();
    const onShield = vi.fn();
    render(
      <SpecialHud
        debug={baseDebug({ special: specialState() })}
        onSwing={onSwing}
        onShield={onShield}
      />,
    );
    expect(screen.getByTestId('special-state').textContent).toContain('assault');
    expect(screen.getByTestId('special-btn-shield')).toBeDisabled();
    fireEvent.click(screen.getByTestId('special-btn-swing-sledge_hammer'));
    fireEvent.click(screen.getByTestId('special-btn-swing-pickaxe'));
    expect(onSwing).toHaveBeenNthCalledWith(1, 'sledge_hammer');
    expect(onSwing).toHaveBeenNthCalledWith(2, 'pickaxe');
    expect(screen.getByTestId('special-btn-grapple-fire')).toBeDisabled();
  });

  it('toggles shield and shows cooldown/grapple/kit state and rejection notice', () => {
    const onShield = vi.fn();
    const onGrappleFire = vi.fn();
    const onGrappleRelease = vi.fn();
    const onAmmoKitPlace = vi.fn();
    render(
      <SpecialHud
        debug={baseDebug({
          loadout: { ...baseDebug().loadout!, classId: 'support', gadget: 'heavy_ammo_kit' },
          special: specialState({
            classId: 'support',
            gadget: 'heavy_ammo_kit',
            ammoKitKind: 'heavy_ammo_kit',
            ammoKitUses: 1,
            ammoKitMaxUses: 2,
            ammoKitCooldown: 3.5,
            grenades: 1,
            maxGrenades: 3,
            ammoKits: [
              {
                id: 4,
                kind: 'heavy_ammo_kit',
                ownerId: 7,
                team: 1,
                posX: 1,
                posY: 0,
                posZ: -2,
                radius: 5,
                charges: 2,
                maxCharges: 6,
                remainingMs: 9000,
              },
            ],
            accepted: false,
            reason: 'cooldown',
          }),
          specialNotice: '操作被拒绝：冷却中',
        })}
        onShield={onShield}
        onGrappleFire={onGrappleFire}
        onGrappleRelease={onGrappleRelease}
        onAmmoKitPlace={onAmmoKitPlace}
      />,
    );
    expect(screen.getByTestId('special-grenades').textContent).toContain('1/3');
    expect(screen.getByTestId('special-btn-ammokit-heavy_ammo_kit')).toBeDisabled();
    expect(screen.getByTestId('special-btn-shield')).toBeDisabled();
    expect(screen.getByTestId('special-kit-4').textContent).toContain('2/6');
    expect(screen.getByTestId('special-notice').textContent).toContain('冷却');
    expect(screen.getByTestId('special-rejection').textContent).toContain('冷却');
  });

  it('fires shield/grapple callbacks when loadout matches and cooldowns are ready', () => {
    const onShield = vi.fn();
    const onGrappleFire = vi.fn();
    const onGrappleRelease = vi.fn();
    const { rerender } = render(
      <SpecialHud
        debug={baseDebug({
          loadout: { ...baseDebug().loadout!, gadget: 'riot_shield' },
          special: specialState({ gadget: 'riot_shield' }),
        })}
        onShield={onShield}
      />,
    );
    fireEvent.click(screen.getByTestId('special-btn-shield'));
    expect(onShield).toHaveBeenCalledWith(true);
    rerender(
      <SpecialHud
        debug={baseDebug({
          loadout: { ...baseDebug().loadout!, gadget: 'grappling_hook' },
          special: specialState({
            gadget: 'grappling_hook',
            grappleActive: true,
            grappleAnchorX: 2,
            grappleAnchorY: 5,
            grappleAnchorZ: -3,
          }),
        })}
        onGrappleFire={onGrappleFire}
        onGrappleRelease={onGrappleRelease}
      />,
    );
    expect(screen.getByTestId('special-btn-grapple-fire')).toBeDisabled();
    expect(screen.getByTestId('special-grapple').textContent).toContain('拉拽中');
    fireEvent.click(screen.getByTestId('special-btn-grapple-release'));
    expect(onGrappleRelease).toHaveBeenCalledTimes(1);
  });
});
