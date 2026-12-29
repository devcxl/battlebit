import { fireEvent, render, screen } from '@testing-library/react';
import { VehicleHud } from './VehicleHud';
import type { GameSessionDebug } from '../net/game-client';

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
    vehicles: null,
    localVehicle: null,
    nearVehicle: null,
    vehicleNotice: null,
    ...overrides,
  };
}

const truckLocal = {
  vehicleId: 3,
  type: 'truck',
  team: 1,
  seat: 0,
  seatCount: 6,
  speed: 8.4,
  health: 280,
  maxHealth: 300,
  alive: true,
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  verticalSpeed: 0,
  pitch: 0,
  roll: 0,
  weapons: [],
  driver: true,
  occupants: [
    { seat: 0, playerId: 7 },
    { seat: 2, playerId: 42 },
  ],
};

describe('VehicleHud', () => {
  it('renders seat/speed/health/passengers while riding and switches seats on click', () => {
    const onExit = vi.fn();
    const onSwitchSeat = vi.fn();
    const onCycleSeat = vi.fn();
    const onHorn = vi.fn();
    render(
      <VehicleHud
        debug={baseDebug({ localVehicle: truckLocal })}
        onExit={onExit}
        onSwitchSeat={onSwitchSeat}
        onCycleSeat={onCycleSeat}
        onHorn={onHorn}
      />,
    );
    expect(screen.getByTestId('vehicle-status').textContent).toContain('座位 1/6 · 驾驶');
    expect(screen.getByTestId('vehicle-status').textContent).toContain('速度 8.4 m/s');
    expect(screen.getByTestId('vehicle-status').textContent).toContain('血量 280/300');
    expect(screen.getByTestId('vehicle-status').textContent).toContain('乘客 2/6');
    expect(screen.getByTestId('vehicle-passengers').textContent).toContain('1号位 你');
    expect(screen.getByTestId('vehicle-passengers').textContent).toContain('3号位 玩家#42');

    // Current and occupied seats are disabled; free seat click switches.
    expect(screen.getByTestId('vehicle-seat-0')).toBeDisabled();
    expect(screen.getByTestId('vehicle-seat-2')).toBeDisabled();
    expect(screen.getByTestId('vehicle-seat-1')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('vehicle-seat-1'));
    expect(onSwitchSeat).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByTestId('vehicle-cycle-seat'));
    expect(onCycleSeat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('vehicle-horn'));
    expect(onHorn).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('vehicle-exit'));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('shows interaction prompt when near a vehicle and enter on click', () => {
    const onEnter = vi.fn();
    render(
      <VehicleHud
        debug={baseDebug({
          nearVehicle: { vehicleId: 9, type: 'truck', team: 1, distance: 3.2, alive: true },
        })}
        onEnter={onEnter}
      />,
    );
    expect(screen.getByTestId('vehicle-prompt').textContent).toContain('靠近 运输卡车');
    expect(screen.getByTestId('vehicle-prompt').textContent).toContain('距离 3.2 m');
    expect(screen.getByTestId('vehicle-prompt').textContent).toContain('按 E 上车');
    fireEvent.click(screen.getByTestId('vehicle-enter'));
    expect(onEnter).toHaveBeenCalledWith(9);
  });

  it('renders helicopter altitude/vertical speed and M134 ammo/heat for door gunners', () => {
    const heliLocal = {
      ...truckLocal,
      type: 'helicopter',
      seat: 2,
      seatCount: 8,
      driver: false,
      y: 12.5,
      verticalSpeed: 2.4,
      weapons: [
        {
          seat: 2,
          slot: 'm134_left',
          ammo: 320,
          reserve: 800,
          heat: 0.42,
          overheated: false,
          reloading: false,
        },
        {
          seat: 3,
          slot: 'm134_right',
          ammo: 400,
          reserve: 800,
          heat: 0,
          overheated: false,
          reloading: false,
        },
      ],
    };
    const { rerender } = render(<VehicleHud debug={baseDebug({ localVehicle: heliLocal })} />);
    const status = screen.getByTestId('vehicle-status').textContent ?? '';
    expect(status).toContain('座位 3/8');
    expect(status).toContain('高度 12.5 m');
    expect(status).toContain('垂直 2.4 m/s');
    const gun = screen.getByTestId('vehicle-gun').textContent ?? '';
    expect(gun).toContain('M134 弹药 320');
    expect(gun).toContain('备弹 800');
    expect(gun).toContain('热量 42%');
    expect(screen.getByTestId('vehicle-seat-2').textContent).toContain('左舱门 M134');
    expect(screen.getByTestId('vehicle-gun-hints').textContent).toContain('左键开火');

    rerender(
      <VehicleHud
        debug={baseDebug({
          localVehicle: {
            ...heliLocal,
            weapons: [
              { ...heliLocal.weapons[0], heat: 1, overheated: true, reloading: true },
              heliLocal.weapons[1],
            ],
          },
        })}
      />,
    );
    const hot = screen.getByTestId('vehicle-gun').textContent ?? '';
    expect(hot).toContain('过热');
    expect(hot).toContain('换弹中');
  });

  it('renders APC 9-seat HUD with 25mm ammo/cooldown/turret aim and seat labels', () => {
    const apcLocal = {
      ...truckLocal,
      vehicleId: 5,
      type: 'apc',
      seat: 0,
      seatCount: 9,
      health: 600,
      maxHealth: 600,
      driver: true,
      weapons: [
        {
          seat: 0,
          slot: '25mm_autocannon',
          ammo: 49,
          reserve: 150,
          heat: 0.25,
          overheated: false,
          reloading: false,
          cooldown: 0.35,
          aimYaw: Math.PI / 2,
          aimPitch: -0.1,
        },
      ],
    };
    render(<VehicleHud debug={baseDebug({ localVehicle: apcLocal })} />);
    const status = screen.getByTestId('vehicle-status').textContent ?? '';
    expect(status).toContain('座位 1/9');
    expect(status).toContain('血量 600/600');
    const gun = screen.getByTestId('vehicle-gun').textContent ?? '';
    expect(gun).toContain('25mm 自动炮 弹药 49');
    expect(gun).toContain('备弹 150');
    expect(gun).toContain('冷却 0.35s');
    expect(gun).toContain('炮塔 90°');
    expect(screen.getByTestId('vehicle-seat-0').textContent).toContain('25mm');
    expect(screen.getByTestId('vehicle-gun-hints').textContent).toContain('左键开火');
  });

  it('shows denial notices and renders nothing when no vehicle context exists', () => {
    const { rerender } = render(<VehicleHud debug={baseDebug()} />);
    expect(screen.queryByTestId('vehicle-hud')).toBeNull();
    rerender(<VehicleHud debug={baseDebug({ vehicleNotice: '载具操作被拒绝：距离过远' })} />);
    expect(screen.getByTestId('vehicle-notice').textContent).toContain('距离过远');
  });
});
