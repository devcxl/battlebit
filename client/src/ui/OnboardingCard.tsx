import { useEffect, useRef, useState } from 'react';
import type { GameSessionDebug } from '../net/game-client';
import {
  ONBOARDING_STEP_COUNT,
  advanceOnboardingStep,
  buildOnboardingSteps,
  createOnboardingTracker,
  onboardingFrameFromDebug,
  type OnboardingStepIndex,
  type OnboardingTrackerState,
} from './onboarding-model';
import type { GameSettings } from '../input/settings';
import { useGameSettings } from '../state/use-game-settings';
import { buildHudModel } from './hud-model';

export interface OnboardingCardProps {
  debug: GameSessionDebug | null;
  visible: boolean;
  /** 换房/重看时递增，重置步骤与基线。 */
  resetKey: string;
  onSkip: () => void;
  onComplete: () => void;
}

interface TrackerSlot {
  key: string;
  state: OnboardingTrackerState;
}

/**
 * 不阻断操作的三步新手任务卡：不自动聚焦、不拦截键鼠、不覆盖中心准星安全区；
 * 文案按当前按键绑定实时渲染，完成/跳过后由父组件持久化并收起。
 */
export function OnboardingCard({
  debug,
  visible,
  resetKey,
  onSkip,
  onComplete,
}: OnboardingCardProps) {
  const settings: GameSettings = useGameSettings();
  const [step, setStep] = useState<OnboardingStepIndex>(0);
  const [collapsed, setCollapsed] = useState(false);
  const trackerRef = useRef<TrackerSlot | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    setCollapsed(false);
  }, [resetKey]);

  useEffect(() => {
    if (!visible) {
      trackerRef.current = null;
      return;
    }
    const frame = onboardingFrameFromDebug(debug);
    if (!frame) return;
    if (!trackerRef.current || trackerRef.current.key !== resetKey) {
      trackerRef.current = { key: resetKey, state: createOnboardingTracker(frame) };
      setStep(0);
      return;
    }
    const result = advanceOnboardingStep(trackerRef.current.state, frame);
    trackerRef.current.state = result.state;
    if (result.completed) {
      onCompleteRef.current();
      return;
    }
    if (result.advanced) {
      setStep(result.state.step);
    }
  }, [debug, visible, resetKey]);

  if (!visible || !debug) return null;
  const steps = buildOnboardingSteps(settings.bindings);
  const content = steps[step] ?? steps[0];
  const model = buildHudModel(debug);
  const target = model?.objectiveDirection ?? null;
  const targetHint =
    step === 2 && target
      ? `当前推荐目标 ${target.pointId}（${target.ownerLabel}）· ${target.distanceText}`
      : null;

  return (
    <aside
      className="hud-onboarding"
      data-testid="onboarding-card"
      data-step={step}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-ui-interactive="true"
      aria-label="新手引导"
      aria-live="polite"
    >
      <div className="hud-onboarding-head">
        <strong>新手引导</strong>
        <span className="hud-onboarding-progress" data-testid="onboarding-progress">
          第 {step + 1} / {ONBOARDING_STEP_COUNT} 步
        </span>
        <span className="hud-onboarding-dots" aria-hidden="true">
          {Array.from({ length: ONBOARDING_STEP_COUNT }, (_, index) => (
            <span
              key={index}
              className={index === step ? 'is-active' : index < step ? 'is-done' : ''}
            />
          ))}
        </span>
        <button
          type="button"
          className="hud-collapse-btn"
          data-testid="onboarding-collapse"
          aria-expanded={!collapsed}
          aria-controls="hud-onboarding-body"
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? '展开' : '收起'}
        </button>
        <button
          type="button"
          className="hud-collapse-btn"
          data-testid="onboarding-skip"
          onClick={onSkip}
        >
          跳过
        </button>
      </div>
      <div id="hud-onboarding-body" className="hud-onboarding-body" hidden={collapsed}>
        <div className="hud-onboarding-step" data-testid="onboarding-step-title">
          {content.title}
        </div>
        <p className="hud-onboarding-text" data-testid="onboarding-text">
          {content.text}
        </p>
        {targetHint && (
          <p className="hud-onboarding-hint" data-testid="onboarding-target">
            {targetHint}
          </p>
        )}
        <p className="hud-onboarding-hint" data-testid="onboarding-hint">
          {content.hint}
        </p>
      </div>
    </aside>
  );
}
