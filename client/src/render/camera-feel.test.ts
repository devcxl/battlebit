import {
  ADS_FOV_SCALE,
  BASE_LOOK_SENSITIVITY,
  FIRST_PERSON_EYE_HEIGHT,
  FIRST_PERSON_PITCH_LIMIT,
  FirstPersonCameraRig,
  adsHorizontalFov,
  adsSensitivityRatio,
  applyLookDelta,
  clampPitch,
  computeLookSensitivity,
  exponentialAlpha,
  horizontalFovForVertical,
  verticalFovForHorizontal,
} from './camera-feel';

const ASPECT = 16 / 9;

describe('camera FOV / ADS sensitivity math', () => {
  it('defaults to 90° horizontal FOV and converts with aspect ratio', () => {
    const vertical = verticalFovForHorizontal(90, ASPECT);
    expect(vertical).toBeCloseTo(58.7155, 3);
    expect(horizontalFovForVertical(vertical, ASPECT)).toBeCloseTo(90, 10);
    // 垂直 75° 在 16:9 约 107.5° 水平
    expect(horizontalFovForVertical(75, 16 / 9)).toBeCloseTo(107.5, 0);
  });

  it('ADS sensitivity ratio follows tan(ads_fov/2)/tan(hip_fov/2)', () => {
    const adsFov = adsHorizontalFov(90, ASPECT, ADS_FOV_SCALE);
    expect(adsFov).toBeCloseTo(67.4, 0);
    const expected =
      Math.tan((adsFov * Math.PI) / 360) / Math.tan((90 * Math.PI) / 360);
    const ratio = adsSensitivityRatio(90, ASPECT, ADS_FOV_SCALE);
    expect(ratio).toBeCloseTo(expected, 12);
    expect(ratio).toBeLessThan(1);
  });

  it('computes hip vs ADS sensitivity with setting multipliers and FOV changes', () => {
    const settings = { fov: 90, sensitivity: 1, adsSensitivity: 1 };
    const hip = computeLookSensitivity(settings, { aiming: false, aspect: ASPECT });
    expect(hip).toBeCloseTo(BASE_LOOK_SENSITIVITY, 12);
    const ads = computeLookSensitivity(settings, { aiming: true, aspect: ASPECT });
    expect(ads).toBeCloseTo(
      BASE_LOOK_SENSITIVITY * adsSensitivityRatio(90, ASPECT, ADS_FOV_SCALE),
      12,
    );
    const wider = computeLookSensitivity(
      { ...settings, adsSensitivity: 1.5 },
      { aiming: true, aspect: ASPECT },
    );
    expect(wider).toBeCloseTo(ads * 1.5, 12);
    const fast = computeLookSensitivity(
      { ...settings, sensitivity: 2 },
      { aiming: false, aspect: ASPECT },
    );
    expect(fast).toBeCloseTo(BASE_LOOK_SENSITIVITY * 2, 12);
  });

  it('applies invert Y and clamps pitch to ±89°', () => {
    const normal = applyLookDelta({ yaw: 0, pitch: 0 }, 0, 100, BASE_LOOK_SENSITIVITY, false);
    expect(normal.pitch).toBeLessThan(0);
    const inverted = applyLookDelta({ yaw: 0, pitch: 0 }, 0, 100, BASE_LOOK_SENSITIVITY, true);
    expect(inverted.pitch).toBeGreaterThan(0);
    expect(clampPitch(10)).toBeCloseTo(FIRST_PERSON_PITCH_LIMIT, 10);
    expect(clampPitch(-10)).toBeCloseTo(-FIRST_PERSON_PITCH_LIMIT, 10);
    expect(applyLookDelta({ yaw: 0, pitch: 0 }, 0, 100000, BASE_LOOK_SENSITIVITY, false).pitch).toBeCloseTo(
      -FIRST_PERSON_PITCH_LIMIT,
      10,
    );
  });

  it('exponential smoothing alpha is frame-rate independent', () => {
    // 1 秒内 30 帧与 144 帧平滑的累计衰减一致（1-exp(-rate*dt)）。
    const rate = 8;
    let a30 = 0;
    let a144 = 0;
    const target = 1;
    for (let i = 0; i < 30; i += 1) a30 += (target - a30) * exponentialAlpha(rate, 1 / 30);
    for (let i = 0; i < 144; i += 1) a144 += (target - a144) * exponentialAlpha(rate, 1 / 144);
    expect(a30).toBeCloseTo(a144, 6);
    expect(a30).toBeCloseTo(1 - Math.exp(-rate), 6);
  });
});

describe('FirstPersonCameraRig', () => {
  const baseTarget = {
    pos: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    eyeHeight: FIRST_PERSON_EYE_HEIGHT,
    baseFovDeg: 90,
    aspect: ASPECT,
  };

  it('follows feet position + 1.62m eye height, clamps pitch and snaps on hard cut', () => {
    const rig = new FirstPersonCameraRig();
    const pose = rig.update(1 / 60, { ...baseTarget, pos: { x: 3, y: 2, z: -4 }, pitch: 10 });
    expect(pose.position[0]).toBeCloseTo(3);
    expect(pose.position[1]).toBeCloseTo(2 + FIRST_PERSON_EYE_HEIGHT);
    expect(pose.position[2]).toBeCloseTo(-4);
    expect(pose.pitch).toBeCloseTo(FIRST_PERSON_PITCH_LIMIT);
    expect(pose.horizontalFov).toBeCloseTo(90, 6);

    rig.reset('respawn');
    expect(rig.getDebug().hardCutCount).toBe(1);
    expect(rig.getDebug().lastHardCutReason).toBe('respawn');
    const snapped = rig.update(1 / 60, {
      ...baseTarget,
      pos: { x: 100, y: 5, z: 50 },
      yaw: 1,
    });
    expect(snapped.position[0]).toBeCloseTo(100);
    expect(snapped.yaw).toBeCloseTo(1);
  });

  it('smooths sprint FOV and ADS FOV transitions with 1-exp(-rate*dt)', () => {
    const rig = new FirstPersonCameraRig();
    rig.update(1 / 60, baseTarget);
    const sprint1 = rig.update(1 / 60, { ...baseTarget, sprinting: true });
    expect(sprint1.horizontalFov).toBeGreaterThan(90);
    expect(sprint1.horizontalFov).toBeLessThan(90 * 1.05);
    let last = sprint1;
    for (let i = 0; i < 120; i += 1) last = rig.update(1 / 60, { ...baseTarget, sprinting: true });
    expect(last.horizontalFov).toBeCloseTo(90 * 1.05, 1);

    // reducedMotion 关闭冲刺视野变化。
    rig.reset('test');
    rig.update(1 / 60, baseTarget);
    let reduced = rig.update(
      1 / 60,
      { ...baseTarget, sprinting: true },
      { reducedMotion: true },
    );
    for (let i = 0; i < 120; i += 1) {
      reduced = rig.update(1 / 60, { ...baseTarget, sprinting: true }, { reducedMotion: true });
    }
    expect(reduced.horizontalFov).toBeCloseTo(90, 1);

    // ADS 目标 FOV 为水平 ~67.4°。
    let aimed = rig.update(1 / 60, { ...baseTarget, aiming: true });
    for (let i = 0; i < 120; i += 1) aimed = rig.update(1 / 60, { ...baseTarget, aiming: true });
    expect(aimed.horizontalFov).toBeCloseTo(adsHorizontalFov(90, ASPECT), 1);
    expect(aimed.adsBlend).toBeCloseTo(1, 3);
  });

  it('smooths vehicle camera at 1-exp(-rate*dt) and snaps after reset (seat/enter/exit)', () => {
    const rig = new FirstPersonCameraRig();
    const target = {
      ...baseTarget,
      mode: 'vehicle' as const,
      eyeHeight: 0.95,
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
    };
    rig.update(1 / 60, target);
    const moved = { ...target, pos: { x: 10, y: 0, z: 0 }, yaw: 1 };
    const oneFrame = rig.update(1 / 60, moved);
    // 平滑跟随：单帧只走一部分，不会瞬移。
    expect(oneFrame.position[0]).toBeGreaterThan(0);
    expect(oneFrame.position[0]).toBeLessThan(10);
    expect(oneFrame.yaw).toBeGreaterThan(0);
    expect(oneFrame.yaw).toBeLessThan(1);
    // 30fps 与 144fps 经过 0.5 秒后的进度一致。
    const run = (fps: number) => {
      const r = new FirstPersonCameraRig();
      r.update(1 / 60, target);
      const frames = Math.round(0.5 * fps);
      let p = r.update(1 / 60, moved);
      for (let i = 1; i < frames; i += 1) p = r.update(1 / fps, moved);
      return p.position[0];
    };
    expect(run(30)).toBeCloseTo(run(144), 1);
    // 硬切：respawn/seat 切换后立即贴合新目标。
    rig.reset('vehicle-seat');
    const snap = rig.update(1 / 60, moved);
    expect(snap.position[0]).toBeCloseTo(10, 6);
    expect(snap.yaw).toBeCloseTo(1, 6);
  });

  it('adds landing dip, decays it exponentially and respects reduced motion', () => {
    const rig = new FirstPersonCameraRig();
    rig.update(1 / 60, baseTarget);
    rig.triggerLanding(1);
    const dipped = rig.update(1 / 60, baseTarget);
    expect(dipped.eyeOffset).toBeLessThan(0);
    expect(dipped.landingOffset).toBeLessThan(0);
    let recovered = dipped;
    for (let i = 0; i < 120; i += 1) recovered = rig.update(1 / 60, baseTarget);
    expect(recovered.eyeOffset).toBeCloseTo(0, 3);

    rig.reset('test');
    rig.update(1 / 60, baseTarget);
    rig.triggerLanding(1);
    const reduced = rig.update(1 / 60, baseTarget, { reducedMotion: true });
    expect(Math.abs(reduced.eyeOffset)).toBeLessThan(Math.abs(dipped.eyeOffset) / 2);
  });

  it('applies external shake offset last with shakeIntensity and reducedMotion scaling', () => {
    const rig = new FirstPersonCameraRig();
    rig.update(1 / 60, baseTarget);
    rig.setShakeOffset({ y: 0.1, pitch: 0.05, roll: 0.02 });
    const full = rig.update(1 / 60, baseTarget, { shakeIntensity: 1 });
    expect(full.position[1]).toBeCloseTo(FIRST_PERSON_EYE_HEIGHT + 0.1, 6);
    expect(full.pitch).toBeCloseTo(0.05, 6);
    expect(full.roll).toBeCloseTo(0.02, 6);

    const half = rig.update(1 / 60, baseTarget, { shakeIntensity: 0.5 });
    expect(half.position[1]).toBeCloseTo(FIRST_PERSON_EYE_HEIGHT + 0.05, 6);
    const zero = rig.update(1 / 60, baseTarget, { shakeIntensity: 0 });
    expect(zero.position[1]).toBeCloseTo(FIRST_PERSON_EYE_HEIGHT, 6);

    const reduced = rig.update(1 / 60, baseTarget, {
      shakeIntensity: 1,
      reducedMotion: true,
    });
    expect(reduced.position[1]).toBeLessThan(full.position[1]);
    expect(reduced.position[1]).toBeGreaterThan(FIRST_PERSON_EYE_HEIGHT);
    rig.setShakeOffset(null);
    expect(rig.update(1 / 60, baseTarget).position[1]).toBeCloseTo(FIRST_PERSON_EYE_HEIGHT, 6);
  });
});
