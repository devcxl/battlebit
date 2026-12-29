import {
  HIT_STOP_MAX_SECONDS,
  HIT_STOP_MIN_SECONDS,
  CombatFeedbackController,
} from './feedback';
import { CombatEffects, computeDamageAngleDeg } from './effects';
import { EventKind, type Event } from '../protocol';

function event(partial: Partial<Event> & Pick<Event, 'kind'>): Event {
  return {
    tick: 1,
    actorId: 0,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    dirX: 0,
    dirY: 0,
    dirZ: 0,
    ...partial,
  };
}

describe('combat feedback grading', () => {
  it('small hit has no extra screen feedback; kill gives large hit-stop + light shake', () => {
    const fb = new CombatFeedbackController();
    const small = fb.onLocalHit(false);
    expect(small.grade).toBe('small');
    expect(small.hitStopApplied).toBe(0);
    expect(small.shakeApplied).toBe(0);

    const kill = fb.onLocalKill(false);
    expect(kill.grade).toBe('large');
    expect(kill.hitStopApplied).toBeGreaterThanOrEqual(HIT_STOP_MIN_SECONDS);
    expect(kill.hitStopApplied).toBeLessThanOrEqual(HIT_STOP_MAX_SECONDS);
    expect(kill.hitStopApplied).toBeCloseTo(0.06, 6);
    expect(kill.shakeApplied).toBeGreaterThan(0);
    expect(fb.timeScale).toBe(0);
    fb.update(0.06);
    expect(fb.timeScale).toBe(1);

    const headshot = fb.onLocalKill(true);
    expect(headshot.hitStopApplied).toBeCloseTo(0.08, 6);
  });

  it('clamps hit-stop durations to 0.04–0.15s and overlaps take the longest deadline', () => {
    const fb = new CombatFeedbackController({
      hitStop: { killSeconds: 0.5, downedSeconds: 0.01, nearExplosionSeconds: 0.2 },
    });
    const kill = fb.onLocalKill(false);
    expect(kill.hitStopApplied).toBeCloseTo(HIT_STOP_MAX_SECONDS, 6);
    fb.update(0.05);
    const remainingBefore = fb.getState().hitStopRemaining;
    expect(remainingBefore).toBeCloseTo(0.1, 6);
    // 较短重叠不缩短当前剩余时间（取最长截止）。
    const downed = fb.onLocalDowned();
    expect(downed.hitStopApplied).toBeCloseTo(HIT_STOP_MIN_SECONDS, 6);
    fb.update(0.04);
    expect(fb.getState().hitStopRemaining).toBeCloseTo(0.06, 6);
    // 近爆炸大 hit-stop 取最大。
    const explosion = fb.onExplosion(2);
    expect(explosion.hitStopApplied).toBeCloseTo(HIT_STOP_MAX_SECONDS, 6);
    expect(fb.getState().hitStopRemaining).toBeCloseTo(HIT_STOP_MAX_SECONDS, 6);
  });

  it('hit-stop can be disabled by scale 0 or config switch and reduced motion dampens it', () => {
    const off = new CombatFeedbackController({ hitStop: { scale: 0 } });
    expect(off.onLocalKill(false).hitStopApplied).toBe(0);
    expect(off.timeScale).toBe(1);

    const scale = new CombatFeedbackController({ hitStop: { scale: 0.5 } });
    expect(scale.onLocalKill(false).hitStopApplied).toBeCloseTo(0.03, 6);

    const reduced = new CombatFeedbackController();
    reduced.setReducedMotion(true);
    expect(reduced.onLocalKill(false).hitStopApplied).toBeCloseTo(0.015, 6);
    const shakeNormal = new CombatFeedbackController().onLocalDamaged(90).shakeApplied;
    const shakeReduced = reduced.onLocalDamaged(90).shakeApplied;
    expect(shakeReduced).toBeCloseTo(shakeNormal * 0.25, 6);
  });

  it('flash throttles to <=3 per second and overlap keeps the longest remaining time', () => {
    const fb = new CombatFeedbackController({ flash: { durationSeconds: 0.2 } });
    expect(fb.onLocalDamaged(0).flashApplied).toBe(true);
    expect(fb.onLocalDamaged(0).flashApplied).toBe(true);
    expect(fb.onLocalDamaged(0).flashApplied).toBe(true);
    const fourth = fb.onLocalDamaged(0);
    expect(fourth.flashApplied).toBe(false);
    expect(fb.getState().flashCountLastSecond).toBe(3);
    // 重叠命中取最长截止：剩余时长保持 0.2（而非被重置成更短/更长）。
    fb.update(0.05);
    expect(fb.getState().flashRemaining).toBeCloseTo(0.15, 6);
    // 1 秒窗口后重新允许闪屏（update 单步上限 0.25s）。
    for (let i = 0; i < 5; i += 1) fb.update(0.25);
    expect(fb.onLocalDamaged(0).flashApplied).toBe(true);
  });

  it('tracks damage direction arc angle with expiry', () => {
    const angle = computeDamageAngleDeg({ x: 0, y: 0, z: 0 }, 0, { x: 5, y: 0, z: 0 });
    expect(angle).toBeCloseTo(90, 5); // 敌人在正右方
    const behind = computeDamageAngleDeg({ x: 0, y: 0, z: 0 }, 0, { x: 0, y: 0, z: 5 });
    expect(Math.abs(behind)).toBeCloseTo(180, 5);
    const fb = new CombatFeedbackController({ flash: { damageDirectionSeconds: 1 } });
    fb.onLocalDamaged(90);
    expect(fb.getState().damageDirection?.angleDeg).toBe(90);
    fb.update(0.25);
    fb.update(0.25);
    expect(fb.getState().damageDirection?.ttl).toBeCloseTo(0.5, 6);
    fb.update(0.25);
    fb.update(0.25);
    fb.update(0.25);
    expect(fb.getState().damageDirection).toBeNull();
  });

  it('classifies explosions: near = large (hit-stop + strong shake), far = medium shake, too far = none', () => {
    const fb = new CombatFeedbackController();
    const near = fb.onExplosion(3);
    expect(near.grade).toBe('large');
    expect(near.hitStopApplied).toBeCloseTo(0.14, 6);
    expect(near.shakeApplied).toBeGreaterThan(0.8);

    const medium = new CombatFeedbackController();
    const far = medium.onExplosion(25);
    expect(far.grade).toBe('medium');
    expect(far.hitStopApplied).toBe(0);
    expect(far.shakeApplied).toBeGreaterThan(0);
    expect(far.shakeApplied).toBeLessThan(near.shakeApplied);

    const none = medium.onExplosion(200);
    expect(none.shakeApplied).toBe(0);
    expect(none.hitStopApplied).toBe(0);
  });

  it('shake offset decays deterministically to zero and keeps center unobstructed (camera only)', () => {
    const fb = new CombatFeedbackController();
    fb.onExplosion(2);
    fb.update(1 / 60);
    const shaken = fb.getShakeOffset();
    expect(Math.abs(shaken.pitch) + Math.abs(shaken.yaw) + Math.abs(shaken.x)).toBeGreaterThan(0);
    for (let i = 0; i < 600; i += 1) fb.update(1 / 60);
    const settled = fb.getShakeOffset();
    expect(settled).toEqual({ x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 });
  });
});

describe('CombatEffects feedback integration', () => {
  it('server hit/kill/damage events trigger graded feedback state and sounds', () => {
    const sounds: string[] = [];
    const effects = new CombatEffects({ sound: (slot) => sounds.push(slot) });
    effects.setLocalPlayerId(1);
    effects.setLocalTransform({ x: 0, y: 0, z: 0 }, 0);

    // 大：本地击杀 → hit-stop + 轻震 + hit marker/kill 音效。
    effects.onServerEvent(
      event({ kind: EventKind.PlayerDied, actorId: 1, targetId: 2, param2: 1 }),
    );
    const killState = effects.getState();
    expect(killState.hitMarker).toBeGreaterThan(0);
    expect(killState.hitStopRemaining).toBeGreaterThanOrEqual(0.04);
    expect(killState.timeScale).toBe(0);
    effects.update(0.2);
    expect(effects.getState().timeScale).toBe(1);

    // 中：本地受击 → 方向红弧 + 闪屏 + 短震（攻击者在右侧 90°）。
    effects.onServerEvent(
      event({ kind: EventKind.CombatDamage, actorId: 2, targetId: 1, value: 20 }),
      { attackerPosition: { x: 5, y: 0, z: 0 } },
    );
    const dmgState = effects.getState();
    expect(dmgState.damageFlash).toBeGreaterThan(0);
    expect(dmgState.damageDirection?.angleDeg).toBeCloseTo(90, 4);
    expect(dmgState.shake?.pitch).toBeDefined();
    expect(sounds).toContain('damage_taken');

    // 大：近爆炸 → hit-stop + 强震。
    effects.onServerEvent(
      event({ kind: EventKind.RPGExploded, posX: 2, posY: 0, posZ: 0, value: 6 }),
    );
    expect(effects.getState().hitStopRemaining).toBeGreaterThanOrEqual(0.04);
    expect(effects.getState().timeScale).toBe(0);

    // 回收/复活清空反馈状态。
    effects.onServerEvent(event({ kind: EventKind.PlayerSpawned, actorId: 1 }));
    expect(effects.getState().hitStopRemaining).toBe(0);
    expect(effects.getState().damageFlash).toBe(0);
  });

  it('caps flash events from rapid hits at <=3 per second through CombatEffects', () => {
    const effects = new CombatEffects();
    effects.setLocalPlayerId(1);
    effects.setLocalTransform({ x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 8; i += 1) {
      effects.onServerEvent(
        event({ kind: EventKind.CombatDamage, actorId: 2, targetId: 1, value: 5 }),
        { attackerPosition: { x: 0, y: 0, z: -3 } },
      );
      effects.update(0.02);
    }
    expect(effects.getState().flashCountLastSecond).toBeLessThanOrEqual(3);
    expect(effects.getState().damageDirection?.ttl).toBeGreaterThan(0);
  });
});
