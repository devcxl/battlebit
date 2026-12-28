import { fireEvent, render, screen } from '@testing-library/react';
import { EngineerHud } from './EngineerHud';
import type { GameSessionDebug } from '../net/game-client';
import type { ToolState } from '../protocol';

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
    displayedPos: { x: 10, y: 0, z: 0 },
    authoritativePos: null,
    predictedYaw: 0,
    grounded: true,
    latencyMs: 20,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat: { hud: { health: 100, armor: 30, dead: false } } as unknown as GameSessionDebug['combat'],
    match: null,
    feed: [],
    roomId: 'room-1',
    vehicles: null,
    localVehicle: null,
    nearVehicle: null,
    vehicleNotice: null,
    ...overrides,
  };
}

const rpgTool: ToolState = {
  accepted: true,
  reason: '',
  toolId: 'rpg7',
  variant: 'heat',
  variants: [
    { id: 'heat', ammo: 1, reserve: 5 },
    { id: 'frag', ammo: 1, reserve: 5 },
    { id: 'tandem', ammo: 1, reserve: 2 },
  ],
  cooldown: 1.5,
  repairing: false,
  targetId: 0,
  targetHealth: 0,
  targetMaxHealth: 0,
};

const repairTool: ToolState = {
  accepted: true,
  reason: '',
  toolId: 'repair_tool',
  variant: '',
  variants: [],
  cooldown: 0,
  repairing: true,
  targetId: 3,
  targetHealth: 223,
  targetMaxHealth: 300,
};

describe('EngineerHud', () => {
  it('shows RPG variants, ammo and cooldown and sends variant switch', () => {
    const onSelectVariant = vi.fn();
    render(
      <EngineerHud
        debug={baseDebug({
          loadout: {
            accepted: true,
            reason: '',
            classId: 'engineer',
            primary: 'scorpion_evo',
            secondary: 'm9',
            gadget: 'rpg7',
            armor: 'standard',
            bandages: 6,
            maxArmor: 30,
            maxHealth: 100,
            moveSpeedMultiplier: 1,
            damageReduction: 0.07,
            isCaptain: false,
            playerId: 7,
            applied: true,
            attachments: '',
          },
          tool: rpgTool,
        })}
        onSelectVariant={onSelectVariant}
      />,
    );
    expect(screen.getByTestId('engineer-rpg')).toBeTruthy();
    expect(screen.getByTestId('rpg-active-variant').textContent).toContain('HEAT');
    expect(screen.getByTestId('rpg-variant-heat').textContent).toContain('1/5');
    expect(screen.getByTestId('rpg-variant-tandem').textContent).toContain('1/2');
    expect(screen.getByTestId('rpg-ammo-status').textContent).toContain('冷却 1.5s');
    fireEvent.click(screen.getByTestId('rpg-variant-tandem'));
    expect(onSelectVariant).toHaveBeenCalledWith('tandem');
  });

  it('shows repair tool status and nearby damaged vehicle repair buttons', () => {
    const onRepairVehicle = vi.fn();
    render(
      <EngineerHud
        debug={baseDebug({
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
            moveSpeedMultiplier: 1,
            damageReduction: 0.07,
            isCaptain: false,
            playerId: 7,
            applied: true,
            attachments: '',
          },
          tool: repairTool,
          vehicles: {
            tick: 100,
            vehicles: [
              {
                id: 3,
                type: 'truck',
                team: 1,
                posX: 13,
                posY: 0,
                posZ: 0,
                yaw: 0,
                speed: 0,
                health: 223,
                maxHealth: 300,
                alive: true,
                seats: [],
                seatCount: 6,
                verticalSpeed: 0,
                pitch: 0,
                roll: 0,
                weapons: [],
              },
              {
                id: 4,
                type: 'truck',
                team: 1,
                posX: 80,
                posY: 0,
                posZ: 0,
                yaw: 0,
                speed: 0,
                health: 100,
                maxHealth: 300,
                alive: true,
                seats: [],
                seatCount: 6,
                verticalSpeed: 0,
                pitch: 0,
                roll: 0,
                weapons: [],
              },
            ],
          },
        })}
        onRepairVehicle={onRepairVehicle}
      />,
    );
    expect(screen.getByTestId('engineer-repair')).toBeTruthy();
    expect(screen.getByTestId('repair-tool-status').textContent).toContain('范围 5.5 m');
    expect(screen.getByTestId('repair-progress').textContent).toContain('223/300');
    expect(screen.queryByTestId('repair-vehicle-4')).toBeNull();
    fireEvent.click(screen.getByTestId('repair-vehicle-3'));
    expect(onRepairVehicle).toHaveBeenCalledWith(3);
  });

  it('displays localized rejection reasons', () => {
    render(
      <EngineerHud
        debug={baseDebug({
          loadout: {
            accepted: true,
            reason: '',
            classId: 'engineer',
            primary: 'scorpion_evo',
            secondary: 'm9',
            gadget: 'rpg7',
            armor: 'standard',
            bandages: 6,
            maxArmor: 30,
            maxHealth: 100,
            moveSpeedMultiplier: 1,
            damageReduction: 0.07,
            isCaptain: false,
            playerId: 7,
            applied: true,
            attachments: '',
          },
          tool: { ...rpgTool, accepted: false, reason: 'cooldown' },
        })}
      />,
    );
    expect(screen.getByTestId('engineer-notice').textContent).toContain('冷却中');
  });
});
