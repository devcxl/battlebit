import { fireEvent, render, screen } from '@testing-library/react';
import { DebugOverlayControls } from './DebugOverlayControls';
import { ALL_DEBUG_LAYERS, type DebugOverlayViewState } from '../render/debug-overlay';
import { CommandBus } from '../state/command-bus';

function makeState(overrides: Partial<DebugOverlayViewState> = {}): DebugOverlayViewState {
  return {
    enabled: true,
    layers: { ...ALL_DEBUG_LAYERS },
    counts: {
      collisionBoxes: 338,
      destructibleBoxes: 279,
      heightfieldSegments: 4704,
      controlPoints: 5,
      spawnZones: 2,
      spawnPoints: 16,
      vehicleSpawns: 8,
    },
    render: { calls: 12, triangles: 3456 },
    ...overrides,
  };
}

describe('DebugOverlayControls', () => {
  it('toggles the overlay and individual layers through the command bus', () => {
    const bus = new CommandBus();
    const executed: Array<{ name: string; payload?: unknown }> = [];
    const original = bus.execute.bind(bus);
    bus.execute = ((name: string, payload?: unknown) => {
      executed.push({ name, payload });
      return original(name, payload);
    }) as CommandBus['execute'];

    render(<DebugOverlayControls debug={makeState()} bus={bus} />);
    expect(screen.getByTestId('debug-controls')).toBeInTheDocument();
    expect(screen.getByTestId('debug-toggle')).toHaveTextContent('关闭调试叠加层');
    expect(screen.getByTestId('debug-render-stats')).toHaveTextContent('12 calls');

    fireEvent.click(screen.getByTestId('debug-toggle'));
    fireEvent.click(screen.getByTestId('debug-layer-heightfield'));

    expect(executed).toEqual([
      { name: 'debug.toggle', payload: undefined },
      { name: 'debug.toggleLayer', payload: 'heightfield' },
    ]);
  });

  it('reflects layer visibility and counts in buttons', () => {
    const bus = new CommandBus();
    const state = makeState({
      enabled: false,
      layers: { ...ALL_DEBUG_LAYERS, heightfield: false },
      render: null,
    });
    render(<DebugOverlayControls debug={state} bus={bus} />);
    expect(screen.getByTestId('debug-layer-heightfield')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByTestId('debug-layer-collision')).toHaveTextContent('338 盒');
    expect(screen.getByTestId('debug-layer-collision')).toHaveTextContent('可破坏 279');
    expect(screen.getByTestId('debug-render-stats')).toHaveTextContent('不计入主渲染统计');
    expect(screen.queryByText(/等待首帧/)).not.toBeInTheDocument();
  });
});
