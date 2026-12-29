import { act, fireEvent, render, screen } from '@testing-library/react';
import { OnboardingCard } from './OnboardingCard';
import type { GameSessionDebug } from '../net/game-client';
import { MatchStatus } from '../protocol';
import {
  defaultGameBindings,
  getGameSettingsStore,
  reloadGameSettingsStoreForTests,
} from '../input/settings';

function makeDebug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 1,
    lastProcessedSeq: 0,
    nextSeq: 0,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 0,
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
      decalCapacity: 0,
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
    match: {
      status: MatchStatus.Running,
      blueTickets: 500,
      redTickets: 500,
      timeRemainingMs: 1800000,
      elapsedMs: 0,
      durationMs: 1800000,
      winner: 0,
      reason: '',
      points: [
        { id: 'A', name: 'A', owner: 0, progress: 0.1, progressTeam: 1, spawnLocked: false, posX: 0, posY: 0, posZ: -50, radius: 18 },
        { id: 'B', name: 'B', owner: 2, progress: 0, progressTeam: 0, spawnLocked: false, posX: 80, posY: 0, posZ: 0, radius: 18 },
      ],
      spawns: [],
      dead: false,
      respawnRemainingMs: 0,
      canRespawn: false,
      team: 1,
      tick: 1,
    },
    feed: [],
    roomId: 'training',
    mapId: 'training-400m',
    ...overrides,
  };
}

function withFrame(base: GameSessionDebug, patch: {
  pos?: { x: number; z: number };
  yaw?: number;
  ammo?: number;
}): GameSessionDebug {
  const next = structuredClone(base);
  if (patch.pos) {
    next.displayedPos = { x: patch.pos.x, y: 0, z: patch.pos.z };
    next.predictedPos = { x: patch.pos.x, y: 0, z: patch.pos.z };
  }
  if (patch.yaw !== undefined) next.predictedYaw = patch.yaw;
  if (patch.ammo !== undefined) next.combat.hud.ammo = patch.ammo;
  return next;
}

describe('OnboardingCard', () => {
  beforeEach(() => {
    localStorage.clear();
    reloadGameSettingsStoreForTests();
  });

  it('advances through three steps, renders live key bindings and completes', () => {
    const onComplete = vi.fn();
    const onSkip = vi.fn();
    let current = makeDebug();
    const { rerender } = render(
      <OnboardingCard debug={current} visible resetKey="r1" onSkip={onSkip} onComplete={onComplete} />,
    );
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 1 / 3 步');
    expect(screen.getByTestId('onboarding-text')).toHaveTextContent('移动鼠标');

    // 实时改键：文案随设置更新
    act(() => {
      getGameSettingsStore().setBinding('moveForward', 'KeyI');
    });
    expect(screen.getByTestId('onboarding-text')).toHaveTextContent('I');
    act(() => {
      getGameSettingsStore().setBinding('moveForward', defaultGameBindings().moveForward);
    });

    // 移动推进到第 2 步
    current = withFrame(current, { pos: { x: 0, z: 2 } });
    rerender(<OnboardingCard debug={current} visible resetKey="r1" onSkip={onSkip} onComplete={onComplete} />);
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 2 / 3 步');
    expect(screen.getByTestId('onboarding-text')).toHaveTextContent('开火');
    expect(screen.getByTestId('onboarding-text')).toHaveTextContent('开镜');
    expect(screen.getByTestId('onboarding-text')).toHaveTextContent('换弹');

    // 开火推进到第 3 步（显示当前推荐目标）
    current = withFrame(current, { ammo: 29 });
    rerender(<OnboardingCard debug={current} visible resetKey="r1" onSkip={onSkip} onComplete={onComplete} />);
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 3 / 3 步');
    expect(screen.getByTestId('onboarding-target')).toHaveTextContent('当前推荐目标 A');

    // 进入据点并开始占领 → 自动完成
    const captured = structuredClone(current);
    captured.displayedPos = { x: 0, y: 0, z: -45 };
    captured.predictedPos = { x: 0, y: 0, z: -45 };
    captured.match!.points[0].progress = 0.2;
    captured.match!.points[0].progressTeam = 1;
    rerender(<OnboardingCard debug={captured} visible resetKey="r1" onSkip={onSkip} onComplete={onComplete} />);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('calls onSkip from the skip button and does not render when hidden', () => {
    const onSkip = vi.fn();
    const onComplete = vi.fn();
    const { rerender } = render(
      <OnboardingCard debug={makeDebug()} visible resetKey="r1" onSkip={onSkip} onComplete={onComplete} />,
    );
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    expect(onSkip).toHaveBeenCalledTimes(1);
    rerender(
      <OnboardingCard debug={makeDebug()} visible={false} resetKey="r1" onSkip={onSkip} onComplete={onComplete} />,
    );
    expect(screen.queryByTestId('onboarding-card')).not.toBeInTheDocument();
  });

  it('can be collapsed and expanded without losing the current step', () => {
    render(<OnboardingCard debug={makeDebug()} visible resetKey="r1" onSkip={vi.fn()} onComplete={vi.fn()} />);
    expect(screen.getByTestId('onboarding-text')).toBeVisible();
    fireEvent.click(screen.getByTestId('onboarding-collapse'));
    expect(screen.getByTestId('onboarding-collapse')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('onboarding-card')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('onboarding-text')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('onboarding-collapse'));
    expect(screen.getByTestId('onboarding-text')).toBeVisible();
  });

  it('resets steps when resetKey changes for replay', () => {
    const current = makeDebug();
    const { rerender } = render(
      <OnboardingCard debug={current} visible resetKey="r1" onSkip={vi.fn()} onComplete={vi.fn()} />,
    );
    const moved = withFrame(current, { pos: { x: 0, z: 3 } });
    rerender(<OnboardingCard debug={moved} visible resetKey="r1" onSkip={vi.fn()} onComplete={vi.fn()} />);
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 2 / 3 步');
    rerender(<OnboardingCard debug={moved} visible resetKey="r2" onSkip={vi.fn()} onComplete={vi.fn()} />);
    expect(screen.getByTestId('onboarding-progress')).toHaveTextContent('第 1 / 3 步');
  });
});
