import { describe, expect, it } from 'vitest';
import { CombatFeedback } from './feedback';

describe('CombatFeedback（战斗反馈）', () => {
  it('命中后在短时间内显示命中标记，超时后自动消失', () => {
    const feedback = new CombatFeedback();

    feedback.recordHit(10);

    expect(feedback.snapshot(10.1).hitMarkerVisible).toBe(true);
    expect(feedback.snapshot(10.25).hitMarkerVisible).toBe(false);
  });

  it('记录最新击杀消息并在有效期结束后清空', () => {
    const feedback = new CombatFeedback();

    feedback.recordKill('敌军 #7', 5);

    expect(feedback.snapshot(6).killMessage).toBe('击杀 敌军 #7');
    expect(feedback.snapshot(8.1).killMessage).toBeNull();
  });

  it('reset 清空所有未过期反馈', () => {
    const feedback = new CombatFeedback();
    feedback.recordHit(10);
    feedback.recordKill('敌军 #1', 10);

    feedback.reset();

    expect(feedback.snapshot(10.1)).toEqual({ hitMarkerVisible: false, killMessage: null });
  });
});
