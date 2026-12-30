import {
  AutoQualityController,
  DEGRADATION_LADDER,
  DYNAMIC_RESOLUTION_MAX,
  DYNAMIC_RESOLUTION_MIN,
  DynamicResolutionController,
  QUALITY_CONFIGS,
  computeRenderPixelRatio,
  detectQualityTier,
  effectiveRenderSettings,
  describeDegradationStep,
  describeQualityNotice,
  loadQualityOverride,
  parseQualityParam,
  pixelBudgetUsage,
  resolveQuality,
  saveQualityOverride,
} from './quality';

function fakeStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('quality tiers and detection', () => {
  it('defines three tiers with the spec pixel budgets and DPR cap <= 2', () => {
    expect(QUALITY_CONFIGS.low.pixelBudget).toBe(1_000_000);
    expect(QUALITY_CONFIGS.medium.pixelBudget).toBe(1_500_000);
    expect(QUALITY_CONFIGS.high.pixelBudget).toBe(2_300_000);
    for (const cfg of Object.values(QUALITY_CONFIGS)) {
      expect(cfg.maxDpr).toBeLessThanOrEqual(2);
    }
    expect(QUALITY_CONFIGS.low.shadows).toBe(false);
    expect(QUALITY_CONFIGS.high.bloom).toBe(true);
  });

  it('auto-detects tiers from injectable GPU/device info', () => {
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (Google, SwiftShader Device)' })).toBe('low');
    expect(detectQualityTier({ gpuRenderer: 'llvmpipe (LLVM 17)' })).toBe('low');
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (NVIDIA GeForce RTX 3060)' })).toBe('high');
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (NVIDIA GeForce GTX 1050)' })).toBe('medium');
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620)' })).toBe('low');
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (Intel, Intel(R) HD Graphics 530)' })).toBe('low');
    expect(detectQualityTier({ gpuRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)' })).toBe('medium');
    expect(detectQualityTier({ deviceMemory: 4, hardwareConcurrency: 8 })).toBe('low');
    expect(detectQualityTier({ deviceMemory: 16, hardwareConcurrency: 12, devicePixelRatio: 1 })).toBe(
      'medium',
    );
    expect(detectQualityTier({ devicePixelRatio: 3, hardwareConcurrency: 8, deviceMemory: 8 })).toBe(
      'low',
    );
  });

  it('applies URL > localStorage > auto precedence', () => {
    const detection = { gpuRenderer: 'RTX 3060' };
    expect(resolveQuality({ detection }).tier).toBe('high');
    expect(resolveQuality({ detection }).source).toBe('auto');

    const stored = resolveQuality({ detection, storedPreference: 'low' });
    expect(stored.tier).toBe('low');
    expect(stored.source).toBe('storage');

    const url = resolveQuality({ detection, urlPreference: 'medium', storedPreference: 'low' });
    expect(url.tier).toBe('medium');
    expect(url.source).toBe('url');

    const forcedAuto = resolveQuality({
      detection,
      urlPreference: 'auto',
      storedPreference: 'low',
    });
    expect(forcedAuto.tier).toBe('high');
    expect(forcedAuto.preference).toBe('auto');
  });

  it('persists and parses user overrides', () => {
    const storage = fakeStorage();
    expect(loadQualityOverride(storage)).toBeNull();
    saveQualityOverride('high', storage);
    expect(loadQualityOverride(storage)).toBe('high');
    saveQualityOverride('auto', storage);
    expect(loadQualityOverride(storage)).toBe('auto');
    saveQualityOverride('invalid' as never, storage);
    expect(loadQualityOverride(storage)).toBeNull();

    expect(parseQualityParam('?quality=low')).toBe('low');
    expect(parseQualityParam('?quality=HIGH')).toBe('high');
    expect(parseQualityParam('?quality=auto')).toBe('auto');
    expect(parseQualityParam('?quality=ultra')).toBeNull();
    expect(parseQualityParam('')).toBeNull();
  });
});

describe('pixel budget and DPR', () => {
  it('clamps effective pixel ratio by DPR cap, pixel budget and dynamic scale', () => {
    const high1080 = computeRenderPixelRatio({
      tier: 'high',
      width: 1920,
      height: 1080,
      devicePixelRatio: 3,
    });
    expect(high1080).toBeLessThanOrEqual(2);
    expect(high1080).toBeCloseTo(Math.sqrt(2_300_000 / (1920 * 1080)), 5);
    expect(pixelBudgetUsage(1920, 1080, high1080, 'high').withinBudget).toBe(true);

    const medium1080 = computeRenderPixelRatio({
      tier: 'medium',
      width: 1920,
      height: 1080,
      devicePixelRatio: 2,
    });
    // 预算 1.5M / 2.07M => ratio ≈ 0.85（低于 DPR 2）
    expect(medium1080).toBeLessThan(1);
    expect(pixelBudgetUsage(1920, 1080, medium1080, 'medium').withinBudget).toBe(true);

    const low4k = computeRenderPixelRatio({
      tier: 'low',
      width: 3840,
      height: 2160,
      devicePixelRatio: 2,
    });
    expect(pixelBudgetUsage(3840, 2160, low4k, 'low').withinBudget).toBe(true);

    const scaled = computeRenderPixelRatio({
      tier: 'high',
      width: 1280,
      height: 720,
      devicePixelRatio: 1,
      dynamicScale: 0.6,
    });
    expect(scaled).toBeCloseTo(0.6, 5);

    const clampedLow = computeRenderPixelRatio({
      tier: 'high',
      width: 1280,
      height: 720,
      devicePixelRatio: 1,
      dynamicScale: 0.1,
    });
    expect(clampedLow).toBeCloseTo(DYNAMIC_RESOLUTION_MIN, 5);

    const clampedHigh = computeRenderPixelRatio({
      tier: 'high',
      width: 1280,
      height: 720,
      devicePixelRatio: 1,
      dynamicScale: 9,
    });
    expect(clampedHigh).toBeCloseTo(DYNAMIC_RESOLUTION_MAX, 5);
  });
});

describe('dynamic resolution', () => {
  it('decreases on sustained high frame times and clamps at 0.6', () => {
    const dr = new DynamicResolutionController({ windowFrames: 10, step: 0.1 });
    for (let round = 0; round < 5; round += 1) {
      for (let i = 0; i < 10; i += 1) dr.sample(30);
    }
    expect(dr.scale).toBeCloseTo(DYNAMIC_RESOLUTION_MIN, 5);
    for (let i = 0; i < 100; i += 1) dr.sample(40);
    expect(dr.scale).toBe(DYNAMIC_RESOLUTION_MIN);
  });

  it('recovers on low frame times and clamps at 1.0', () => {
    const dr = new DynamicResolutionController({ windowFrames: 5, step: 0.2 });
    dr.setScale(0.6);
    for (let i = 0; i < 100; i += 1) dr.sample(8);
    expect(dr.scale).toBe(DYNAMIC_RESOLUTION_MAX);
    dr.reset();
    expect(dr.scale).toBe(1);
  });

  it('requires two consecutive low windows before stepping resolution back up', () => {
    const dr = new DynamicResolutionController({ windowFrames: 5, step: 0.1 });
    dr.setScale(0.6);
    // One low window records the recovery streak but does not step up yet.
    for (let i = 0; i < 5; i += 1) dr.sample(8);
    expect(dr.scale).toBeCloseTo(0.6, 5);
    // A second consecutive low window steps up once.
    for (let i = 0; i < 5; i += 1) dr.sample(8);
    expect(dr.scale).toBeCloseTo(0.7, 5);
    // A borderline/high window resets the streak; the next low window holds.
    for (let i = 0; i < 5; i += 1) dr.sample(20);
    for (let i = 0; i < 5; i += 1) dr.sample(8);
    expect(dr.scale).toBeCloseTo(0.7, 5);
  });

  it('does not change before the sample window is filled', () => {
    const dr = new DynamicResolutionController({ windowFrames: 30, step: 0.05 });
    for (let i = 0; i < 29; i += 1) dr.sample(50);
    expect(dr.scale).toBe(1);
    dr.sample(50);
    expect(dr.scale).toBeCloseTo(0.95, 5);
  });
});

describe('auto degradation ladder', () => {
  it('applies the exact order Bloom -> shadow -> particles -> resolution -> shadows off', () => {
    const base = effectiveRenderSettings('high', 0);
    expect(base.bloom).toBe(true);
    expect(base.shadows).toBe(true);
    expect(base.shadowReduced).toBe(false);
    expect(base.particleDensity).toBe(1);
    expect(base.resolutionScaleCap).toBe(1);
    expect(base.fxaa).toBe(true);
    expect(effectiveRenderSettings('low', 0).fxaa).toBe(false);
    expect(effectiveRenderSettings('medium', 0).fxaa).toBe(true);

    const level1 = effectiveRenderSettings('high', 1);
    expect(level1.bloom).toBe(false);
    expect(level1.fxaa).toBe(false);
    expect(level1.shadows).toBe(true);
    expect(level1.shadowReduced).toBe(false);

    const level2 = effectiveRenderSettings('high', 2);
    expect(level2.shadowReduced).toBe(true);
    expect(level2.shadowMapSize).toBe(1024);
    expect(level2.shadowUpdateFrames).toBe(4);

    const level3 = effectiveRenderSettings('high', 3);
    expect(level3.particleDensity).toBe(0.5);

    const level4 = effectiveRenderSettings('high', 4);
    expect(level4.resolutionScaleCap).toBe(0.8);

    const level5 = effectiveRenderSettings('high', 5);
    expect(level5.shadows).toBe(false);
    expect(level5.nextDegradationStep).toBeNull();

    expect(DEGRADATION_LADDER).toEqual([
      'bloom',
      'shadowQuality',
      'particles',
      'resolution',
      'shadowsOff',
    ]);
  });

  it('triggers every ladder step when frame time stays over budget', () => {
    const steps: string[] = [];
    const levels: number[] = [];
    const controller = new AutoQualityController({
      tier: 'high',
      windowFrames: 10,
      overBudgetMs: 20,
      onStep: (level, step) => {
        levels.push(level);
        steps.push(step);
      },
    });
    let appliedShadows = true;
    for (let round = 0; round < 6; round += 1) {
      for (let i = 0; i < 10; i += 1) controller.sample(40);
      appliedShadows = controller.settings.shadows;
    }
    expect(steps).toEqual([...DEGRADATION_LADDER]);
    expect(levels).toEqual([1, 2, 3, 4, 5]);
    expect(controller.degradationLevel).toBe(5);
    expect(appliedShadows).toBe(false);
    expect(controller.settings.bloom).toBe(false);
    expect(controller.settings.particleDensity).toBe(0.5);
    expect(controller.settings.resolutionScaleCap).toBe(0.8);
  });

  it('describes degradation/resolution notices without changing explicit user preference', () => {
    expect(describeDegradationStep('bloom')).toContain('泛光');
    expect(describeDegradationStep('shadowsOff')).toContain('阴影');
    const degrade = describeQualityNotice({ kind: 'degrade', level: 2, step: 'shadowQuality' });
    expect(degrade).toContain('第 2 级');
    expect(degrade).toContain('阴影');
    expect(degrade).toContain('手动选择画质');
    expect(describeQualityNotice({ kind: 'resolution', resolutionScale: 0.85 })).toContain('85%');
  });

  it('does not degrade when frame time is within budget and supports manual stepDown', () => {
    const controller = new AutoQualityController({ tier: 'medium', windowFrames: 5 });
    for (let i = 0; i < 100; i += 1) controller.sample(8);
    expect(controller.degradationLevel).toBe(0);
    controller.stepDown();
    expect(controller.degradationLevel).toBe(1);
    expect(controller.settings.bloom).toBe(false);
  });
});
