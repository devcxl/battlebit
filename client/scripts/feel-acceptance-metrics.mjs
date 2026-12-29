#!/usr/bin/env node
// Quantitative acceptance metrics for Task #155 (feel acceptance).
// Reuses the same client TS modules exercised by unit tests (Node strip-types)
// and writes a compact JSON summary for docs/dev/feel-acceptance/.
//
// Usage: node --experimental-strip-types client/scripts/feel-acceptance-metrics.mjs \
//          --out docs/dev/feel-acceptance/quantitative.json
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WeaponFeelController,
  simulateBurstShots,
} from '../src/combat/weapon-feel.ts';
import {
  ADS_FOV_SCALE,
  adsHorizontalFov,
  adsSensitivityRatio,
  computeLookSensitivity,
} from '../src/render/camera-feel.ts';
import { CombatFeedbackController } from '../src/combat/feedback.ts';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outPath = resolve(
  outIdx >= 0 && args[outIdx + 1]
    ? args[outIdx + 1]
    : resolve(here, '../../docs/dev/feel-acceptance/quantitative.json'),
);

const data = JSON.parse(readFileSync(resolve(here, '../../shared/data/weapons.json'), 'utf8'));
const weapons = data.weapons.filter((w) => w.numericId >= 100);
const byId = Object.fromEntries(weapons.map((w) => [w.id, w]));

// ---------------------------------------------------------------- fire cadence
const fireCadence = {
  weaponCount: weapons.length,
  fps: [30, 60, 144],
  seconds: 10,
  maxAbsDelta: 0,
  failures: [],
  samples: [],
};
for (const w of weapons) {
  const expected = w.fireRate * 10;
  for (const fps of [30, 60, 144]) {
    const shots = simulateBurstShots(w, fps, 10);
    const delta = Math.abs(shots - expected);
    if (delta > fireCadence.maxAbsDelta) fireCadence.maxAbsDelta = delta;
    if (delta > 1) {
      fireCadence.failures.push({ weapon: w.id, fps, shots, expected, delta });
    }
    if (['m4a1', 'ak15', 'mp5', 'm200', 'famas', 'kriss_vector'].includes(w.id)) {
      fireCadence.samples.push({
        weapon: w.id,
        fireRate: w.fireRate,
        fps,
        shots,
        expected: Number(expected.toFixed(2)),
        delta: Number(delta.toFixed(3)),
      });
    }
  }
}
fireCadence.ok = fireCadence.failures.length === 0;

// ------------------------------------------------------------------------ TTK
const bands = [0, 20, 50, 100, 150, 300];
const cqbBand = {
  ar: [0.15, 0.65],
  carbine: [0.15, 0.65],
  pdw: [0.15, 0.65],
  smg: [0.15, 0.65],
  lsg: [0.15, 0.65],
  lmg: [0.15, 0.65],
  dmr: [0.2, 1.5],
  sniper: [0.3, 1.5],
  pistol: [0.15, 0.75],
};
function falloffMultiplier(w, distance) {
  const pts = w.falloff;
  if (!pts || pts.length === 0) return 1;
  if (distance <= pts[0].distance) return pts[0].multiplier;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (distance <= b.distance) {
      const span = b.distance - a.distance;
      if (span <= 0) return b.multiplier;
      return a.multiplier + ((b.multiplier - a.multiplier) * (distance - a.distance)) / span;
    }
  }
  return pts[pts.length - 1].multiplier;
}
function shotDamage(w, distance) {
  return Math.max(0, Math.round(w.damage * falloffMultiplier(w, distance)));
}
function ttk(w, distance, hp = 100) {
  const dmg = shotDamage(w, distance);
  const shots = dmg > 0 ? Math.ceil(hp / dmg) : Infinity;
  return { damage: dmg, shots, seconds: Number(((shots - 1) / w.fireRate).toFixed(3)) };
}
const ttkRows = weapons.length * bands.length;
const ttkOutOfBand = [];
const category50m = {};
for (const w of weapons) {
  const row = ttk(w, 50);
  category50m[w.category] ??= { min: Infinity, max: 0, count: 0 };
  category50m[w.category].min = Math.min(category50m[w.category].min, row.seconds);
  category50m[w.category].max = Math.max(category50m[w.category].max, row.seconds);
  category50m[w.category].count += 1;
  const [min, max] = cqbBand[w.category] ?? [0, Infinity];
  if (row.seconds < min || row.seconds > max) {
    ttkOutOfBand.push({ weapon: w.id, category: w.category, seconds: row.seconds, band: [min, max] });
  }
}
const ttkSummary = {
  weaponCount: weapons.length,
  distanceBands: bands,
  rows: ttkRows,
  targetHp: 100,
  armor: 0,
  designReference: 'BattleBit fast tactical band (design parameter, not original values)',
  cqbBands50m: cqbBand,
  category50m,
  outOfBand: ttkOutOfBand,
  samples: ['m4a1', 'ak15', 'mp5', 'm110', 'l96', 'desert_eagle'].map((id) => {
    const w = byId[id];
    return {
      weapon: id,
      category: w.category,
      fireRate: w.fireRate,
      damage: w.damage,
      bands: Object.fromEntries(bands.map((d) => [`${d}m`, ttk(w, d)])),
    };
  }),
  ok: ttkOutOfBand.length === 0 && ttkRows === 47 * 6,
};

// --------------------------------------------------------- recoil & recovery
const m4a1 = byId.m4a1;
const recoil = new WeaponFeelController();
recoil.setWeapon(m4a1);
const burstStates = [];
for (let i = 0; i < 30; i += 1) {
  const step = recoil.update(1 / 60, { firing: true, aiming: false, grounded: true });
  if (step.shots > 0) burstStates.push(step);
}
const afterBurst = recoil.getDebug();
const firstShot = burstStates[0];
for (let i = 0; i < 240; i += 1) {
  recoil.update(1 / 60, { firing: false, aiming: false, grounded: true });
}
const recovered = recoil.getDebug();
const nextBurstFirst = recoil.update(1 / 60, { firing: true, aiming: false, grounded: true });
const recoilSummary = {
  weapon: 'm4a1',
  burstShots: burstStates.length,
  firstShotAimOffsetPitch: firstShot?.aimOffsetPitch ?? null,
  firstShotAimOffsetYaw: firstShot?.aimOffsetYaw ?? null,
  expectedFirstPitch: m4a1.recoil.pitch * 0.85,
  afterBurst: {
    shotIndex: afterBurst.shotIndex,
    aimOffsetPitch: afterBurst.aimOffsetPitch,
    aimOffsetYaw: afterBurst.aimOffsetYaw,
    spreadRad: afterBurst.spreadRad,
    bloomRad: afterBurst.bloomRad,
  },
  afterRecovery: {
    shotIndex: recovered.shotIndex,
    aimOffsetPitch: recovered.aimOffsetPitch,
    aimOffsetYaw: recovered.aimOffsetYaw,
    spreadRad: recovered.spreadRad,
    bloomRad: recovered.bloomRad,
  },
  nextBurstFirst: {
    shots: nextBurstFirst.shots,
    aimOffsetPitch: nextBurstFirst.aimOffsetPitch,
    aimOffsetYaw: nextBurstFirst.aimOffsetYaw,
  },
  ok:
    (firstShot?.aimOffsetYaw ?? 1) === 0 &&
    Math.abs((firstShot?.aimOffsetPitch ?? 0) - m4a1.recoil.pitch * 0.85) < 1e-6 &&
    afterBurst.shotIndex > 0 &&
    Math.abs(recovered.aimOffsetPitch) < 1e-3 &&
    Math.abs(recovered.aimOffsetYaw) < 1e-3 &&
    recovered.shotIndex === 0 &&
    nextBurstFirst.aimOffsetYaw === 0 &&
    Math.abs(nextBurstFirst.aimOffsetPitch - m4a1.recoil.pitch * 0.85) < 1e-6,
};

// ----------------------------------------------------- ADS sensitivity / look
const aspect = 16 / 9;
const ads = {
  aspect: '16:9',
  fovScale: ADS_FOV_SCALE,
  hip90: {
    adsFov: adsHorizontalFov(90, aspect, ADS_FOV_SCALE),
    ratio: adsSensitivityRatio(90, aspect, ADS_FOV_SCALE),
    expectedTan:
      Math.tan((adsHorizontalFov(90, aspect, ADS_FOV_SCALE) * Math.PI) / 360) /
      Math.tan((90 * Math.PI) / 360),
  },
  hip105: {
    adsFov: adsHorizontalFov(105, aspect, ADS_FOV_SCALE),
    ratio: adsSensitivityRatio(105, aspect, ADS_FOV_SCALE),
  },
  settings105: {
    sensitivity: 1.5,
    adsSensitivity: 0.8,
    hipRadPerPx: computeLookSensitivity(
      { fov: 105, sensitivity: 1.5, adsSensitivity: 0.8 },
      { aiming: false, aspect },
    ),
    adsRadPerPx: computeLookSensitivity(
      { fov: 105, sensitivity: 1.5, adsSensitivity: 0.8 },
      { aiming: true, aspect },
    ),
  },
};
ads.settings105.measuredRatio =
  ads.settings105.adsRadPerPx / ads.settings105.hipRadPerPx;
ads.ok =
  Math.abs(
    ads.hip90.ratio -
      Math.tan((ads.hip90.adsFov * Math.PI) / 360) / Math.tan((90 * Math.PI) / 360),
  ) < 1e-12 &&
  Math.abs(
    ads.settings105.measuredRatio -
      ads.hip105.ratio * 0.8,
  ) < 1e-12;

// ------------------------------------------------------- feedback guarantees
const fb = new CombatFeedbackController();
const kill = fb.onLocalKill(false);
const killDefault = kill.hitStopApplied;
const fbReduced = new CombatFeedbackController();
fbReduced.setReducedMotion(true);
const killReduced = fbReduced.onLocalKill(false).hitStopApplied;
const fbScale = new CombatFeedbackController({ hitStop: { scale: 0.5 } });
const killScaled = fbScale.onLocalKill(false).hitStopApplied;
const fbOverlap = new CombatFeedbackController({ hitStop: { killSeconds: 0.15, downedSeconds: 0.04 } });
const firstStop = fbOverlap.onLocalKill(false).hitStopApplied;
fbOverlap.update(0.05);
const shortOverlap = fbOverlap.onLocalDowned().hitStopApplied;
const overlapRemaining = fbOverlap.getState().hitStopRemaining;
const fbFlash = new CombatFeedbackController({ flash: { durationSeconds: 0.2 } });
const flashApplied = [0, 1, 2, 3].map(() => fbFlash.onLocalDamaged(90).flashApplied);
fbFlash.update(0.05);
const flashRemaining = fbFlash.getState().flashRemaining;
const fbShakeNormal = new CombatFeedbackController().onLocalDamaged(90).shakeApplied;
const fbShakeReduced = new CombatFeedbackController();
fbShakeReduced.setReducedMotion(true);
const shakeReduced = fbShakeReduced.onLocalDamaged(90).shakeApplied;
const near = new CombatFeedbackController().onExplosion(2);
const far = new CombatFeedbackController().onExplosion(25);
const none = new CombatFeedbackController().onExplosion(100);
const feedback = {
  hitStop: {
    killDefault,
    killReducedMotion: killReduced,
    killScale05: killScaled,
    clampRange: [0.04, 0.15],
    overlap: {
      firstStop,
      shorterOverlapApplied: shortOverlap,
      remainingAfterOverlap: overlapRemaining,
      expectedMax: 0.15 - 0.05,
    },
  },
  flash: {
    rapidHitsApplied: flashApplied,
    countLastSecond: fbFlash.getState().flashCountLastSecond,
    maxPerSecond: 3,
    overlapRemaining: flashRemaining,
  },
  shake: {
    damageNormal: fbShakeNormal,
    damageReducedMotion: shakeReduced,
    reducedRatio: shakeReduced / fbShakeNormal,
    nearExplosion: { grade: near.grade, hitStop: near.hitStopApplied, shake: near.shakeApplied },
    farExplosion: { grade: far.grade, hitStop: far.hitStopApplied, shake: far.shakeApplied },
    tooFarExplosion: { grade: none.grade, hitStop: none.hitStopApplied, shake: none.shakeApplied },
  },
  ok:
    Math.abs(killDefault - 0.06) < 1e-9 &&
    Math.abs(killReduced - 0.015) < 1e-9 &&
    Math.abs(killScaled - 0.03) < 1e-9 &&
    Math.abs(overlapRemaining - 0.1) < 1e-9 &&
    flashApplied.join(',') === 'true,true,true,false' &&
    fbFlash.getState().flashCountLastSecond === 3 &&
    Math.abs(flashRemaining - 0.15) < 1e-9 &&
    Math.abs(shakeReduced - fbShakeNormal * 0.25) < 1e-9 &&
    near.grade === 'large' &&
    near.hitStopApplied >= 0.1 &&
    far.grade === 'medium' &&
    far.hitStopApplied === 0 &&
    far.shakeApplied > 0 &&
    far.shakeApplied < near.shakeApplied &&
    none.hitStopApplied === 0 &&
    none.shakeApplied === 0,
};

const out = {
  generatedAt: new Date().toISOString(),
  source: 'client/scripts/feel-acceptance-metrics.mjs',
  fireCadence,
  ttk: ttkSummary,
  recoil: recoilSummary,
  ads,
  feedback,
  ok:
    fireCadence.ok &&
    ttkSummary.ok &&
    recoilSummary.ok &&
    ads.ok &&
    feedback.ok,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
console.log(
  `feel-acceptance-metrics: ok=${out.ok} fireMaxDelta=${fireCadence.maxAbsDelta} ` +
    `ttkRows=${ttkSummary.rows} outOfBand=${ttkOutOfBand.length} ` +
    `recoilOk=${recoilSummary.ok} adsRatio105=${ads.hip105.ratio.toFixed(4)} feedbackOk=${feedback.ok}`,
);
if (!out.ok) process.exitCode = 1;
