import {
  formatBindingKey,
  type GameBindingMap,
  type StorageLike,
} from '../input/settings';
import type { GameSessionDebug } from '../net/game-client';
import { STORAGE_KEYS } from '../state/storage';

/**
 * 轻量新手引导（#162）：三步渐进任务卡 + 本地持久化。
 * 这里只包含纯逻辑（状态机/完成条件/文案/存储），便于单测；
 * 不阻断输入、不暂停对局、不改变服务器权威状态。
 */

export const ONBOARDING_STORAGE_KEY = STORAGE_KEYS.onboarding;
export const ONBOARDING_STEP_COUNT = 3;

export type OnboardingStepIndex = 0 | 1 | 2;

export interface OnboardingPersistedState {
  completed: boolean;
  skipped: boolean;
}

export interface OnboardingStepContent {
  title: string;
  text: string;
  hint: string;
}

export function buildOnboardingSteps(bindings: GameBindingMap): OnboardingStepContent[] {
  const key = (id: keyof GameBindingMap) => formatBindingKey(bindings[id]);
  return [
    {
      title: '移动与视角',
      text: `按 ${key('moveForward')} / ${key('moveLeft')} / ${key('moveBack')} / ${key('moveRight')} 移动，移动鼠标转动视角。`,
      hint: `按 ${key('jump')} 跳跃，按 ${key('sprint')} 冲刺，按 ${key('crouch')} 下蹲。`,
    },
    {
      title: '瞄准与开火',
      text: `按 ${key('fire')} 开火，按 ${key('aim')} 开镜瞄准，按 ${key('reload')} 换弹。`,
      hint: '开镜能提高精度并缩小准星；换弹期间无法开火。',
    },
    {
      title: '前往并占领据点',
      text: '跟随 HUD 顶部的目标箭头、距离与进度提示前进，进入据点范围并留在圈内直到占领。',
      hint: '占领据点会削减对方票数；HUD 顶部可切换推荐目标。',
    },
  ];
}

export function sanitizeOnboardingState(raw: unknown): OnboardingPersistedState {
  if (!raw || typeof raw !== 'object') return { completed: false, skipped: false };
  const input = raw as Partial<OnboardingPersistedState>;
  return {
    completed: typeof input.completed === 'boolean' ? input.completed : false,
    skipped: typeof input.skipped === 'boolean' ? input.skipped : false,
  };
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

type Listener = () => void;

export class OnboardingStore {
  private state: OnboardingPersistedState;
  private readonly listeners = new Set<Listener>();
  private readonly storage: StorageLike | null;

  constructor(storage: StorageLike | null = safeLocalStorage()) {
    this.storage = storage;
    this.state = { completed: false, skipped: false };
    try {
      const raw = this.storage?.getItem(ONBOARDING_STORAGE_KEY);
      if (raw) this.state = sanitizeOnboardingState(JSON.parse(raw));
    } catch {
      this.state = { completed: false, skipped: false };
    }
  }

  getSnapshot = (): OnboardingPersistedState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private commit(next: OnboardingPersistedState): OnboardingPersistedState {
    this.state = sanitizeOnboardingState(next);
    try {
      this.storage?.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // 隐私模式/配额不可用时保留内存状态。
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // 订阅者异常不影响保存。
      }
    }
    return this.state;
  }

  markCompleted(): OnboardingPersistedState {
    return this.commit({ ...this.state, completed: true });
  }

  markSkipped(): OnboardingPersistedState {
    return this.commit({ ...this.state, skipped: true });
  }

  /** 测试/设置使用：清除跳过与完成标记，下次进房重新自动显示。 */
  reset(): OnboardingPersistedState {
    return this.commit({ completed: false, skipped: false });
  }
}

let singleton: OnboardingStore | null = null;

export function getOnboardingStore(): OnboardingStore {
  if (!singleton) singleton = new OnboardingStore();
  return singleton;
}

export function getOnboardingState(): OnboardingPersistedState {
  return getOnboardingStore().getSnapshot();
}

export function subscribeOnboarding(listener: Listener): () => void {
  return getOnboardingStore().subscribe(listener);
}

export function markOnboardingCompleted(): OnboardingPersistedState {
  return getOnboardingStore().markCompleted();
}

export function markOnboardingSkipped(): OnboardingPersistedState {
  return getOnboardingStore().markSkipped();
}

export function shouldAutoShowOnboarding(): boolean {
  const state = getOnboardingState();
  return !state.completed && !state.skipped;
}

/** 测试专用：重载单例（重新读取当前 localStorage）。 */
export function reloadOnboardingStoreForTests(): void {
  singleton = new OnboardingStore();
}

export interface OnboardingPointSnapshot {
  id: string;
  owner: number;
  progress: number;
  progressTeam: number;
  radius: number;
  posX: number;
  posZ: number;
}

export interface OnboardingFrame {
  pos: { x: number; z: number } | null;
  yaw: number;
  ammo: number;
  ads: boolean;
  reloading: boolean;
  team: number;
  points: OnboardingPointSnapshot[];
  dead: boolean;
  downed: boolean;
  finished: boolean;
}

export interface OnboardingTrackerState {
  step: OnboardingStepIndex;
  startPos: { x: number; z: number } | null;
  startYaw: number;
  fireAmmo: number | null;
  captureOwners: Record<string, number> | null;
}

export interface OnboardingAdvanceResult {
  state: OnboardingTrackerState;
  advanced: boolean;
  completed: boolean;
}

const MOVE_THRESHOLD_METERS = 1;
const LOOK_THRESHOLD_RADIANS = 0.05;

export function createOnboardingTracker(frame: OnboardingFrame): OnboardingTrackerState {
  return {
    step: 0,
    startPos: frame.pos ? { ...frame.pos } : null,
    startYaw: frame.yaw,
    fireAmmo: null,
    captureOwners: null,
  };
}

function isInsidePoint(frame: OnboardingFrame, point: OnboardingPointSnapshot): boolean {
  if (!frame.pos) return false;
  const radius = point.radius > 0 ? point.radius : 20;
  return Math.hypot(point.posX - frame.pos.x, point.posZ - frame.pos.z) <= radius;
}

/**
 * 根据服务器权威快照推进任务卡：
 * 0 移动/视角（位移 >1m 或转动 >0.05rad）→
 * 1 瞄准/开火（弹药减少一次射击）→
 * 2 前往并占领据点（位于目标据点半径内且己方正在/刚刚占领）。
 */
export function advanceOnboardingStep(
  state: OnboardingTrackerState,
  frame: OnboardingFrame,
): OnboardingAdvanceResult {
  const next: OnboardingTrackerState = { ...state };
  if (frame.finished) {
    return { state: next, advanced: false, completed: false };
  }

  if (next.step === 0) {
    if (!next.startPos && frame.pos) {
      next.startPos = { ...frame.pos };
      next.startYaw = frame.yaw;
      return { state: next, advanced: false, completed: false };
    }
    const moved = Boolean(
      frame.pos &&
        next.startPos &&
        Math.hypot(frame.pos.x - next.startPos.x, frame.pos.z - next.startPos.z) >=
          MOVE_THRESHOLD_METERS,
    );
    const looked = Math.abs(frame.yaw - next.startYaw) >= LOOK_THRESHOLD_RADIANS;
    if (!moved && !looked) {
      return { state: next, advanced: false, completed: false };
    }
    next.step = 1;
    next.fireAmmo = frame.ammo;
    return { state: next, advanced: true, completed: false };
  }

  if (next.step === 1) {
    if (next.fireAmmo === null) {
      next.fireAmmo = frame.ammo;
      return { state: next, advanced: false, completed: false };
    }
    if (frame.ammo >= next.fireAmmo) {
      return { state: next, advanced: false, completed: false };
    }
    next.step = 2;
    next.captureOwners = Object.fromEntries(frame.points.map((p) => [p.id, p.owner]));
    return { state: next, advanced: true, completed: false };
  }

  // Step 2: reach and capture an objective (only while alive).
  if (frame.dead || frame.downed) {
    return { state: next, advanced: false, completed: false };
  }
  if (!next.captureOwners) {
    next.captureOwners = Object.fromEntries(frame.points.map((p) => [p.id, p.owner]));
  }
  const owners = next.captureOwners;
  const allAlreadyOwned = frame.points.length > 0 && frame.points.every((p) => owners[p.id] === frame.team);
  for (const point of frame.points) {
    if (!isInsidePoint(frame, point)) continue;
    const capturing = point.progressTeam === frame.team && point.progress > 0.01;
    const flipped = point.owner === frame.team && owners[point.id] !== frame.team;
    if (capturing || flipped) {
      return { state: next, advanced: false, completed: true };
    }
  }
  if (allAlreadyOwned) {
    for (const point of frame.points) {
      if (isInsidePoint(frame, point) && point.owner === frame.team) {
        return { state: next, advanced: false, completed: true };
      }
    }
  }
  return { state: next, advanced: false, completed: false };
}


/** 从 10Hz 节流的会话调试快照提取任务卡所需信号（全部来自服务器权威状态）。 */
export function onboardingFrameFromDebug(debug: GameSessionDebug | null): OnboardingFrame | null {
  if (!debug) return null;
  const pos = debug.displayedPos ?? debug.authoritativePos ?? debug.predictedPos;
  const hud = debug.combat?.hud;
  const match = debug.match;
  return {
    pos: pos ? { x: pos.x, z: pos.z } : null,
    yaw: debug.predictedYaw ?? 0,
    ammo: hud?.ammo ?? 0,
    ads: Boolean(hud?.ads),
    reloading: Boolean(hud?.reloading),
    team: match?.team ?? 0,
    points: (match?.points ?? []).map((p) => ({
      id: p.id,
      owner: p.owner,
      progress: p.progress,
      progressTeam: p.progressTeam,
      radius: p.radius,
      posX: p.posX,
      posZ: p.posZ,
    })),
    dead: Boolean(match?.dead || hud?.dead || debug.medical?.dead),
    downed: Boolean(match?.downed || debug.medical?.downed),
    finished: match?.status === 2,
  };
}
