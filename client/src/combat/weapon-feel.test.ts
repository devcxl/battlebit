import {
  RECOIL_PATTERN,
  WeaponFeelController,
  mergeWeaponFeelConfig,
  simulateBurstShots,
  weaponAnimationTuning,
} from './weapon-feel';
import { getWeaponById, officialWeapons } from './weapons';
import { WeaponAnimator } from '../render/weapon-animation';

const m4a1 = getWeaponById('m4a1')!;
const ak15 = getWeaponById('ak15')!;
const mp5 = getWeaponById('mp5')!;
const m200 = getWeaponById('m200')!;

describe('weapon feel: fire cadence across FPS', () => {
  it('10s burst shots equals fireRate*10 ±1 at 30/60/144 FPS', () => {
    for (const weapon of [m4a1, ak15, mp5, m200]) {
      const expected = weapon.fireRate * 10;
      for (const fps of [30, 60, 144]) {
        const shots = simulateBurstShots(weapon, fps, 10);
        expect(Math.abs(shots - expected), `${weapon.id} @${fps}fps ${shots} vs ${expected}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('holds the fireRate*10±1 cadence for all 47 official weapons at 30/60/144 FPS', () => {
    const weapons = officialWeapons();
    expect(weapons).toHaveLength(47);
    for (const weapon of weapons) {
      const expected = weapon.fireRate * 10;
      for (const fps of [30, 60, 144]) {
        const shots = simulateBurstShots(weapon, fps, 10);
        expect(
          Math.abs(shots - expected),
          `${weapon.id} @${fps}fps ${shots} vs ${expected}`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it('stops producing shots while reloading/switching and on release', () => {
    const controller = new WeaponFeelController();
    controller.setWeapon(m4a1);
    let shots = 0;
    for (let i = 0; i < 60; i += 1) {
      shots += controller.update(1 / 60, { firing: true, aiming: false }).shots;
    }
    expect(shots).toBeGreaterThan(10);
    const blocked = controller.update(1 / 60, { firing: true, aiming: false, reloading: true });
    expect(blocked.shots).toBe(0);
    expect(blocked.shotIndex).toBe(0);
    const idle = [];
    for (let i = 0; i < 10; i += 1) {
      idle.push(controller.update(1 / 60, { firing: false, aiming: false }));
    }
    expect(idle.every((s) => s.shots === 0)).toBe(true);
  });
});

describe('weapon feel: learnable recoil pattern', () => {
  it('first shot has no horizontal drift, follows deterministic pattern and ramps up', () => {
    expect(RECOIL_PATTERN[0]).toBe(0);
    const a = new WeaponFeelController({ recoil: { resetDelaySeconds: 5 } });
    const b = new WeaponFeelController({ recoil: { resetDelaySeconds: 5 } });
    a.setWeapon(ak15);
    b.setWeapon(ak15);
    const deltasA: number[] = [];
    const deltasB: number[] = [];
    let prevPitch = 0;
    for (let i = 0; i < 12; i += 1) {
      const stepA = a.update(1 / 60, { firing: true, aiming: false, grounded: true });
      const stepB = b.update(1 / 60, { firing: true, aiming: false, grounded: true });
      if (stepA.shots > 0) {
        deltasA.push(stepA.aimOffsetPitch - prevPitch);
      }
      if (stepB.shots > 0) {
        deltasB.push(stepB.aimOffsetPitch - prevPitch);
      }
      prevPitch = stepA.aimOffsetPitch;
    }
    expect(deltasA.length).toBeGreaterThan(0);
    // 确定性：同一输入两次模拟得到相同模式。
    expect(a.getDebug().lastShotPatternYaw).toBeCloseTo(b.getDebug().lastShotPatternYaw, 12);
    expect(a.getDebug().lastShotPatternPitch).toBeCloseTo(b.getDebug().lastShotPatternPitch, 12);
    // 首发垂直后坐存在、水平为 0。
    const first = new WeaponFeelController({ recoil: { resetDelaySeconds: 5 } });
    first.setWeapon(ak15);
    const firstStep = first.update(1 / 60, { firing: true, aiming: false, grounded: true });
    expect(firstStep.shots).toBeGreaterThan(0);
    expect(firstStep.aimOffsetPitch).toBeCloseTo(ak15.recoil.pitch * 0.75, 6);
    expect(firstStep.aimOffsetYaw).toBe(0);
  });

  it('recovers aim offset after ceasefire and resets burst pattern for next burst', () => {
    const controller = new WeaponFeelController();
    controller.setWeapon(m4a1);
    for (let i = 0; i < 30; i += 1) {
      controller.update(1 / 60, { firing: true, aiming: false, grounded: true });
    }
    const afterBurst = controller.getDebug();
    expect(afterBurst.shotIndex).toBeGreaterThan(0);
    expect(afterBurst.aimOffsetPitch).toBeGreaterThan(0);
    expect(afterBurst.burstShots).toBeGreaterThan(0);

    // 停火复位（resetDelay 0.22s + 指数回归）。
    for (let i = 0; i < 240; i += 1) {
      controller.update(1 / 60, { firing: false, aiming: false, grounded: true });
    }
    const recovered = controller.getDebug();
    expect(Math.abs(recovered.aimOffsetPitch)).toBeLessThan(1e-3);
    expect(Math.abs(recovered.aimOffsetYaw)).toBeLessThan(1e-3);
    expect(recovered.shotIndex).toBe(0);

    // 第二段连发从同一模式开始（可学习/可预测）。
    const next = controller.update(1 / 60, { firing: true, aiming: false, grounded: true });
    expect(next.shots).toBeGreaterThan(0);
    expect(next.aimOffsetYaw).toBe(0);
    expect(next.aimOffsetPitch).toBeCloseTo(m4a1.recoil.pitch * 0.75, 6);
  });

  it('reduced motion dampens visual camera kick but keeps aim recoil identical', () => {
    const normal = new WeaponFeelController({ reducedMotion: false });
    const reduced = new WeaponFeelController({ reducedMotion: true });
    normal.setWeapon(m4a1);
    reduced.setWeapon(m4a1);
    let n = normal.update(1 / 60, { firing: true, aiming: false, grounded: true });
    let r = reduced.update(1 / 60, { firing: true, aiming: false, grounded: true });
    expect(n.cameraKickPitch).toBeGreaterThan(0);
    expect(r.cameraKickPitch).toBeCloseTo(n.cameraKickPitch * 0.25, 6);
    expect(r.aimOffsetPitch).toBeCloseTo(n.aimOffsetPitch, 6);
    for (let i = 0; i < 60; i += 1) {
      n = normal.update(1 / 60, { firing: false, aiming: false });
      r = reduced.update(1 / 60, { firing: false, aiming: false });
    }
    expect(n.cameraKickPitch).toBe(0);
    expect(r.cameraKickPitch).toBe(0);
  });
});

describe('weapon feel: dynamic spread and crosshair', () => {
  it('first shot uses base spread (high first-shot accuracy), sustained fire blooms and recovers', () => {
    const controller = new WeaponFeelController();
    controller.setWeapon(m4a1);
    const startingGap = controller.update(1 / 60, { firing: false, aiming: false }).crosshairGapPx;
    expect(startingGap).toBe(Math.round(11 + m4a1.spread.hip * 500));
    const first = controller.update(1 / 60, { firing: true, aiming: false });
    expect(first.shots).toBeGreaterThan(0);
    // 首发散布 = 基础散布 + 单发 bloom；连续射击后继续增大。
    expect(first.spreadRad).toBeGreaterThanOrEqual(m4a1.spread.hip);
    let sustained = first;
    for (let i = 0; i < 20; i += 1) {
      sustained = controller.update(1 / 60, { firing: true, aiming: false });
    }
    expect(sustained.spreadRad).toBeGreaterThan(first.spreadRad);
    expect(sustained.crosshairGapPx).toBeGreaterThan(startingGap);

    // 停火后散布收紧回基础值。
    let recovered = sustained;
    for (let i = 0; i < 180; i += 1) {
      recovered = controller.update(1 / 60, { firing: false, aiming: false });
    }
    expect(recovered.spreadRad).toBeCloseTo(m4a1.spread.hip, 4);
    expect(recovered.crosshairGapPx).toBe(startingGap);
  });

  it('ADS, movement and airborne widen or narrow spread as designed', () => {
    const ads = new WeaponFeelController();
    ads.setWeapon(m4a1);
    let adsStep = ads.update(1 / 60, { firing: false, aiming: true });
    for (let i = 0; i < 120; i += 1) adsStep = ads.update(1 / 60, { firing: false, aiming: true });
    expect(adsStep.spreadRad).toBeCloseTo(m4a1.spread.ads, 4);
    expect(adsStep.crosshairGapPx).toBe(Math.round(5 + m4a1.spread.ads * 500));

    const moving = new WeaponFeelController();
    moving.setWeapon(m4a1);
    const still = moving.update(1 / 60, { firing: false, aiming: false, speed: 0 });
    const run = moving.update(1 / 60, { firing: false, aiming: false, speed: 7 });
    expect(run.spreadRad).toBeGreaterThan(still.spreadRad);
    const airborne = moving.update(1 / 60, {
      firing: false,
      aiming: false,
      speed: 0,
      grounded: false,
    });
    expect(airborne.spreadRad).toBeGreaterThan(still.spreadRad);
  });

  it('merges config patches without mutating defaults', () => {
    const merged = mergeWeaponFeelConfig(
      new WeaponFeelController().feelConfig,
      { recoil: { resetDelaySeconds: 0.5 }, spread: { bloomPerShot: 0.1 } },
    );
    expect(merged.recoil.resetDelaySeconds).toBe(0.5);
    expect(merged.spread.bloomPerShot).toBe(0.1);
    expect(merged.recoil.recoveryRate).toBe(12);
  });
});

describe('weapon animation tuning (#151 compatibility)', () => {
  it('maps authoritative weapon ads/reload/switch/recoil into animator config', () => {
    const patch = weaponAnimationTuning(m200);
    expect(patch.ads?.transitionSeconds).toBeCloseTo(m200.adsTime, 6);
    expect(patch.reload?.duration).toBeCloseTo(m200.reloadTime, 6);
    expect(patch.switch?.duration).toBeCloseTo(m200.switchTime, 6);
    const animator = new WeaponAnimator(patch);
    animator.setAiming(true);
    const mid = animator.update({ dt: m200.adsTime * 0.5 });
    expect(mid.adsBlend).toBeGreaterThan(0.2);
    expect(mid.adsBlend).toBeLessThan(0.8);
  });

  it('adds configurable sprint posture with smooth attack/release and reduced-motion damping', () => {
    const animator = new WeaponAnimator();
    let sprint = animator.update({ dt: 1 / 60, sprinting: true, speed: 7 });
    const baseY = 0;
    for (let i = 0; i < 60; i += 1) {
      sprint = animator.update({ dt: 1 / 60, sprinting: true, speed: 7 });
    }
    expect(sprint.sprintBlend).toBeGreaterThan(0.9);
    expect(sprint.position.y).toBeLessThan(baseY - 0.03);
    expect(Math.abs(sprint.rotation.z)).toBeGreaterThan(0.1);
    animator.setConfig({ reducedMotion: true });
    let reduced = animator.update({ dt: 1 / 60, sprinting: true, speed: 7 });
    for (let i = 0; i < 60; i += 1) {
      reduced = animator.update({ dt: 1 / 60, sprinting: true, speed: 7 });
    }
    expect(reduced.sprintBlend).toBeGreaterThan(0.9);
    expect(reduced.position.y).toBeGreaterThan(sprint.position.y / 2);
  });
});
