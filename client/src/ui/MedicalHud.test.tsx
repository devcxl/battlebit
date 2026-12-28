import { fireEvent, render, screen } from '@testing-library/react';
import { BattleHud } from './BattleHud';
import { MedicalHud } from './MedicalHud';
import { MatchHud } from './MatchHud';
import type { GameSessionDebug } from '../net/game-client';
import { MatchStatus, MedicalAction, SpawnKind, type MatchState, type MedicalState } from '../protocol';

function baseMedical(overrides: Partial<MedicalState> = {}): MedicalState {
  return {
    tick: 100,
    playerId: 1,
    downed: false,
    dead: false,
    health: 80,
    maxHealth: 100,
    bleedingRemainingMs: 0,
    bandages: 19,
    maxBandages: 20,
    bandageCooldownMs: 0,
    action: 0,
    actionTargetId: 0,
    actionProgress: 0,
    beingRevivedBy: 0,
    reviveProgress: 0,
    draggedBy: 0,
    draggingTargetId: 0,
    medicKitActive: false,
    medicKitRemainingMs: 0,
    medicKitCooldownMs: 0,
    medicKitPlaceCooldownMs: 0,
    kits: [],
    canGiveUp: false,
    ...overrides,
  };
}

function baseDebug(medical: MedicalState, overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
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
    entities: 2,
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
        health: medical.health,
        armor: 30,
        dead: medical.dead,
        downed: medical.downed,
        ammo: 18,
        reserve: 90,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    medical,
    loadout: {
      accepted: true,
      reason: '',
      classId: 'medic',
      primary: 'mp7',
      secondary: 'm9',
      gadget: 'medic_kit',
      armor: 'standard',
      bandages: 20,
      maxArmor: 30,
      maxHealth: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.07,
      isCaptain: false,
      playerId: 1,
      applied: true,
      attachments: '',
    },
    feed: [],
    roomId: 'room-1',
    ...overrides,
  };
}

function matchState(overrides: Partial<MatchState> = {}): MatchState {
  return {
    status: MatchStatus.Running,
    blueTickets: 10,
    redTickets: 10,
    timeRemainingMs: 60000,
    elapsedMs: 1000,
    durationMs: 300000,
    winner: 0,
    reason: '',
    points: [],
    spawns: [
      { id: 'base', kind: SpawnKind.Base, available: true, locked: false },
      { id: 'cp:A', kind: SpawnKind.ControlPoint, available: false, locked: true, reason: 'spawn_locked' },
      { id: 'squad:9', kind: SpawnKind.SquadMember, available: false, locked: false, reason: 'member_downed', name: '队友 #9' },
      { id: 'beacon:demo-blue', kind: SpawnKind.Beacon, available: true, locked: false, name: '信标 demo-blue' },
      { id: 'vehicle:demo-blue', kind: SpawnKind.Vehicle, available: false, locked: false, reason: 'vehicle_unavailable', name: '载具 demo-blue' },
    ],
    dead: true,
    downed: false,
    bleedRemainingMs: 0,
    respawnRemainingMs: 0,
    canRespawn: true,
    team: 1,
    tick: 100,
    ...overrides,
  };
}

describe('MedicalHud', () => {
  it('shows downed/bleed countdown, revive progress, input restriction and give-up', () => {
    const onAction = vi.fn();
    render(
      <MedicalHud
        debug={baseDebug(
          baseMedical({
            downed: true,
            health: 0,
            bleedingRemainingMs: 12500,
            beingRevivedBy: 9,
            reviveProgress: 0.4,
            draggedBy: 3,
            canGiveUp: true,
          }),
        )}
        onMedicalAction={onAction}
      />,
    );
    expect(screen.getByTestId('medical-status')).toHaveTextContent('倒地/流血中');
    expect(screen.getByTestId('medical-bleed')).toHaveTextContent('12.5s');
    expect(screen.getByTestId('medical-being-revived')).toHaveTextContent('玩家#9');
    expect(screen.getByTestId('medical-being-revived')).toHaveTextContent('40%');
    expect(screen.getByTestId('medical-dragged-by')).toHaveTextContent('玩家#3');
    expect(screen.getByTestId('medical-input-restricted')).toHaveTextContent('无法开火');
    fireEvent.click(screen.getByTestId('medical-give-up'));
    expect(onAction).toHaveBeenCalledWith(MedicalAction.GiveUp, 0);
  });

  it('shows bandages, self heal progress, drag hint and medic kit state', () => {
    const onAction = vi.fn();
    const medical = baseMedical({
      bandages: 18,
      bandageCooldownMs: 250,
      action: 1,
      actionProgress: 0.5,
      draggingTargetId: 5,
      medicKitActive: true,
      medicKitRemainingMs: 4000,
      kits: [
        { id: 2, ownerId: 1, team: 1, posX: 1, posY: 0, posZ: 2, health: 80, maxHealth: 100, remainingMs: 9000, radius: 5 },
      ],
    });
    const { rerender } = render(<MedicalHud debug={baseDebug(medical)} onMedicalAction={onAction} />);
    expect(screen.getByTestId('medical-bandages')).toHaveTextContent('18/20');
    expect(screen.getByTestId('medical-bandage-cooldown')).toHaveTextContent('0.3s');
    expect(screen.getByTestId('medical-bandage-self')).toBeDisabled();
    expect(screen.getByTestId('medical-action-progress')).toHaveTextContent('50%');
    expect(screen.getByTestId('medical-dragging')).toHaveTextContent('玩家#5');
    expect(screen.getByTestId('medical-kit-state')).toHaveTextContent('持续治疗中');
    expect(screen.getByTestId('medical-kit-2')).toHaveTextContent('治疗包 #2');
    rerender(<MedicalHud debug={baseDebug({ ...medical, bandageCooldownMs: 0 })} onMedicalAction={onAction} />);
    fireEvent.click(screen.getByTestId('medical-bandage-self'));
    expect(onAction).toHaveBeenCalledWith(MedicalAction.BandageSelf, 0);
    fireEvent.click(screen.getByTestId('medical-kit-toggle'));
    expect(onAction).toHaveBeenCalledWith(MedicalAction.MedicKitUse, 0);
    fireEvent.click(screen.getByTestId('medical-kit-place'));
    expect(onAction).toHaveBeenCalledWith(MedicalAction.MedicKitPlace, 0);
  });

  it('integrates into BattleHud and shows downed status/bandage counts', () => {
    const d = baseDebug(baseMedical({ downed: true, health: 0, bandages: 12, canGiveUp: true }));
    render(<BattleHud debug={d} />);
    expect(screen.getByTestId('medical-hud')).toBeInTheDocument();
    expect(screen.getByTestId('hud-alive')).toHaveTextContent('倒地');
    expect(screen.getByTestId('hud-bandages')).toHaveTextContent('绷带 12/20');
    expect(screen.queryByTestId('hud-crosshair')).not.toBeInTheDocument();
  });
});

describe('MatchHud full spawn types', () => {
  it('labels base/cp/squad/beacon/vehicle spawns and shows locked/unavailable reasons', () => {
    const onRespawn = vi.fn();
    render(<MatchHud match={matchState()} onRespawn={onRespawn} />);
    expect(screen.getByTestId('respawn-option-base')).toHaveTextContent('基地出生点');
    expect(screen.getByTestId('respawn-option-cp:A')).toBeDisabled();
    expect(screen.getByTestId('respawn-option-cp:A')).toHaveTextContent('重生锁定');
    expect(screen.getByTestId('respawn-option-squad:9')).toBeDisabled();
    expect(screen.getByTestId('respawn-option-squad:9')).toHaveTextContent('队友已倒地');
    expect(screen.getByTestId('respawn-option-beacon:demo-blue')).toHaveTextContent('信标 demo-blue');
    expect(screen.getByTestId('respawn-option-vehicle:demo-blue')).toBeDisabled();
    expect(screen.getByTestId('respawn-option-vehicle:demo-blue')).toHaveTextContent('载具不可用');
    fireEvent.click(screen.getByTestId('respawn-option-beacon:demo-blue'));
    expect(onRespawn).toHaveBeenCalledWith('beacon:demo-blue');
  });
});
