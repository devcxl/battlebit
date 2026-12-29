import {
  ONBOARDING_STORAGE_KEY,
  OnboardingStore,
  advanceOnboardingStep,
  buildOnboardingSteps,
  createOnboardingTracker,
  onboardingFrameFromDebug,
  sanitizeOnboardingState,
  type OnboardingFrame,
} from './onboarding-model';
import { defaultGameBindings } from '../input/settings';
import type { GameSessionDebug } from '../net/game-client';
import { MatchStatus } from '../protocol';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    dump: () => Object.fromEntries(data),
  };
}

function frame(overrides: Partial<OnboardingFrame> = {}): OnboardingFrame {
  return {
    pos: { x: 0, z: 0 },
    yaw: 0,
    ammo: 30,
    ads: false,
    reloading: false,
    team: 1,
    points: [
      { id: 'A', owner: 0, progress: 0, progressTeam: 0, radius: 18, posX: 0, posZ: 50 },
      { id: 'B', owner: 2, progress: 0, progressTeam: 0, radius: 18, posX: 100, posZ: 0 },
    ],
    dead: false,
    downed: false,
    finished: false,
    ...overrides,
  };
}

describe('onboarding persistence store', () => {
  it('defaults to auto-show and persists completion/skip', () => {
    const storage = memoryStorage();
    const store = new OnboardingStore(storage);
    expect(store.getSnapshot()).toEqual({ completed: false, skipped: false });
    store.markSkipped();
    expect(store.getSnapshot()).toEqual({ completed: false, skipped: true });
    expect(JSON.parse(storage.dump()[ONBOARDING_STORAGE_KEY] ?? '{}')).toEqual({
      completed: false,
      skipped: true,
    });
    store.markCompleted();
    const reloaded = new OnboardingStore(storage);
    expect(reloaded.getSnapshot()).toEqual({ completed: true, skipped: true });
    expect(reloaded.reset()).toEqual({ completed: false, skipped: false });
  });

  it('handles corrupt or unavailable storage', () => {
    expect(sanitizeOnboardingState(null)).toEqual({ completed: false, skipped: false });
    expect(sanitizeOnboardingState({ completed: 'yes', skipped: 1 })).toEqual({
      completed: false,
      skipped: false,
    });
    const store = new OnboardingStore(memoryStorage({ [ONBOARDING_STORAGE_KEY]: '{broken' }));
    expect(store.getSnapshot()).toEqual({ completed: false, skipped: false });
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const safe = new OnboardingStore(throwing);
    expect(safe.markCompleted()).toEqual({ completed: true, skipped: false });
  });
});

describe('onboarding steps copy', () => {
  it('uses current key bindings for each step', () => {
    const bindings = {
      ...defaultGameBindings(),
      moveForward: 'KeyI',
      fire: 'KeyF',
      aim: 'KeyZ',
      reload: 'KeyT',
    };
    const steps = buildOnboardingSteps(bindings);
    expect(steps).toHaveLength(3);
    expect(steps[0].text).toContain('I');
    expect(steps[0].text).toContain('移动鼠标');
    expect(steps[1].text).toContain('F');
    expect(steps[1].text).toContain('Z');
    expect(steps[1].text).toContain('T');
    expect(steps[1].hint).toContain('开镜');
    expect(steps[2].text).toContain('据点');
  });

  it('defaults to human-readable keys', () => {
    const steps = buildOnboardingSteps(defaultGameBindings());
    expect(steps[1].text).toBe('按 鼠标左键 开火，按 鼠标右键 开镜瞄准，按 R 换弹。');
  });
});

describe('onboarding tracker state machine', () => {
  it('advances movement → fire → objective capture and completes', () => {
    let tracker = createOnboardingTracker(frame());
    // 轻微晃动不推进
    let result = advanceOnboardingStep(tracker, frame({ pos: { x: 0.1, z: 0 }, yaw: 0.01 }));
    tracker = result.state;
    expect(result.advanced).toBe(false);
    expect(tracker.step).toBe(0);

    // 位移超过 1m → step 1
    result = advanceOnboardingStep(tracker, frame({ pos: { x: 0, z: 2 } }));
    tracker = result.state;
    expect(result.advanced).toBe(true);
    expect(tracker.step).toBe(1);
    expect(tracker.fireAmmo).toBe(30);

    // 开火消耗弹药 → step 2
    result = advanceOnboardingStep(tracker, frame({ pos: { x: 0, z: 2 }, ammo: 29 }));
    tracker = result.state;
    expect(result.advanced).toBe(true);
    expect(tracker.step).toBe(2);
    expect(tracker.captureOwners).toEqual({ A: 0, B: 2 });

    // 距离据点 A（0,50）40m 外不完成
    result = advanceOnboardingStep(tracker, frame({ pos: { x: 0, z: 10 }, ammo: 29 }));
    tracker = result.state;
    expect(result.completed).toBe(false);

    // 进入据点范围但还没有占领进度：不完成
    result = advanceOnboardingStep(tracker, frame({
      pos: { x: 0, z: 45 },
      ammo: 29,
      points: [
        { id: 'A', owner: 0, progress: 0, progressTeam: 0, radius: 18, posX: 0, posZ: 50 },
        { id: 'B', owner: 2, progress: 0, progressTeam: 0, radius: 18, posX: 100, posZ: 0 },
      ],
    }));
    tracker = result.state;
    expect(result.completed).toBe(false);

    // 己方开始占领 → 完成
    result = advanceOnboardingStep(tracker, frame({
      pos: { x: 0, z: 45 },
      ammo: 29,
      points: [
        { id: 'A', owner: 0, progress: 0.12, progressTeam: 1, radius: 18, posX: 0, posZ: 50 },
        { id: 'B', owner: 2, progress: 0, progressTeam: 0, radius: 18, posX: 100, posZ: 0 },
      ],
    }));
    expect(result.completed).toBe(true);
  });

  it('advances on view rotation and on owner flip inside radius', () => {
    let tracker = createOnboardingTracker(frame());
    let result = advanceOnboardingStep(tracker, frame({ yaw: 0.2 }));
    expect(result.advanced).toBe(true);
    tracker = result.state;
    expect(tracker.step).toBe(1);
    result = advanceOnboardingStep(tracker, frame({ yaw: 0.2, ammo: 28 }));
    tracker = result.state;
    expect(tracker.step).toBe(2);

    result = advanceOnboardingStep(tracker, frame({
      pos: { x: 0, z: 40 },
      ammo: 28,
      points: [
        { id: 'A', owner: 1, progress: 0.5, progressTeam: 1, radius: 18, posX: 0, posZ: 50 },
        { id: 'B', owner: 2, progress: 0, progressTeam: 0, radius: 18, posX: 100, posZ: 0 },
      ],
    }));
    expect(result.completed).toBe(true);
  });

  it('does not advance while dead/downed or finished', () => {
    const finished = advanceOnboardingStep(createOnboardingTracker(frame()), frame({ finished: true, pos: { x: 50, z: 50 }, yaw: 1 }));
    expect(finished.advanced).toBe(false);
    expect(finished.completed).toBe(false);
    // dead still allows movement signal but combat flow ignores finished; ensure dead frame at step 2 does not capture
    let tracker = createOnboardingTracker(frame());
    tracker = advanceOnboardingStep(tracker, frame({ pos: { x: 2, z: 0 } })).state;
    tracker = advanceOnboardingStep(tracker, frame({ pos: { x: 2, z: 0 }, ammo: 29 })).state;
    const deadResult = advanceOnboardingStep(tracker, frame({
      dead: true,
      pos: { x: 0, z: 45 },
      ammo: 29,
      points: [
        { id: 'A', owner: 1, progress: 0.5, progressTeam: 1, radius: 18, posX: 0, posZ: 50 },
      ],
    }));
    expect(deadResult.completed).toBe(false);
  });

  it('extracts frame signals from throttled session debug', () => {
    const debug = {
      displayedPos: { x: 3, y: 1, z: 4 },
      predictedYaw: 0.5,
      combat: { hud: { ammo: 12, ads: true, reloading: false, dead: false } },
      match: {
        status: MatchStatus.Running,
        team: 2,
        dead: false,
        downed: false,
        points: [
          { id: 'A', owner: 1, progress: 0.5, progressTeam: 2, radius: 15, posX: 10, posZ: 20, spawnLocked: false, posY: 0, name: 'A' },
        ],
      },
      medical: null,
    } as unknown as GameSessionDebug;
    const extracted = onboardingFrameFromDebug(debug);
    expect(extracted).toMatchObject({
      pos: { x: 3, z: 4 },
      yaw: 0.5,
      ammo: 12,
      ads: true,
      team: 2,
      points: [{ id: 'A', progressTeam: 2, radius: 15, posX: 10, posZ: 20 }],
    });
    expect(onboardingFrameFromDebug(null)).toBeNull();
  });
});
