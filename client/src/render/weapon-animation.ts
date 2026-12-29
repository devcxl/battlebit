/**
 * Procedural first-person weapon animation baseline (bob / sway / recoil / ADS /
 * reload / switch). Pure logic with no Three.js dependency so it can be unit
 * tested and reused by later feel passes (#153/#154). Server state (reloading /
 * switching / active weapon) remains authoritative; this controller only maps
 * that state to local visual curves.
 */

export interface WeaponAnimationConfig {
  /** Master switch: when false all procedural offsets are zero and ADS snaps. */
  enabled: boolean;
  /** Accessibility / low-motion mode: dampens bob/sway/recoil/transition curves. */
  reducedMotion: boolean;
  reducedMotionScale: number;
  /** Muzzle flash visual duration in seconds (default 0.055). */
  muzzleFlashSeconds: number;
  bob: {
    frequency: number;
    lateral: number;
    vertical: number;
    roll: number;
    maxSpeed: number;
    sprintScale: number;
  };
  sway: {
    maxYaw: number;
    maxPitch: number;
    smoothing: number;
    maxRate: number;
    positionX: number;
    positionY: number;
    rotation: number;
  };
  recoil: {
    back: number;
    up: number;
    pitch: number;
    roll: number;
    yaw: number;
    recovery: number;
    maxBack: number;
    maxPitch: number;
  };
  ads: {
    transitionSeconds: number;
    fovScale: number;
  };
  reload: {
    duration: number;
    dip: number;
    back: number;
    roll: number;
    pitch: number;
  };
  switch: {
    duration: number;
    lower: number;
    roll: number;
    back: number;
  };
  sprint: {
    lower: number;
    roll: number;
    pitch: number;
    rate: number;
  };
}

export type WeaponAnimationConfigPatch = {
  [K in keyof WeaponAnimationConfig]?: WeaponAnimationConfig[K] extends object
    ? Partial<WeaponAnimationConfig[K]>
    : WeaponAnimationConfig[K];
};

export function createDefaultWeaponAnimationConfig(): WeaponAnimationConfig {
  return {
    enabled: true,
    reducedMotion: false,
    reducedMotionScale: 0.25,
    muzzleFlashSeconds: 0.055,
    bob: {
      frequency: 7.5,
      lateral: 0.005,
      vertical: 0.0035,
      roll: 0.012,
      maxSpeed: 5.2,
      sprintScale: 1.35,
    },
    sway: {
      maxYaw: 0.05,
      maxPitch: 0.04,
      smoothing: 14,
      maxRate: 4.5,
      positionX: 0.12,
      positionY: 0.1,
      rotation: 1,
    },
    recoil: {
      back: 0.014,
      up: 0.008,
      pitch: 0.022,
      roll: 0.03,
      yaw: 0.012,
      recovery: 10,
      maxBack: 0.05,
      maxPitch: 0.09,
    },
    ads: {
      transitionSeconds: 0.18,
      fovScale: 0.7,
    },
    reload: {
      duration: 2.4,
      dip: 0.12,
      back: 0.045,
      roll: 0.45,
      pitch: 0.22,
    },
    switch: {
      duration: 0.35,
      lower: 0.2,
      roll: 0.35,
      back: 0.04,
    },
    sprint: {
      lower: 0.05,
      roll: 0.16,
      pitch: 0.09,
      rate: 9,
    },
  };
}

export function mergeWeaponAnimationConfig(
  base: WeaponAnimationConfig,
  patch?: WeaponAnimationConfigPatch,
): WeaponAnimationConfig {
  if (!patch) return base;
  const next: WeaponAnimationConfig = {
    ...base,
    bob: { ...base.bob },
    sway: { ...base.sway },
    recoil: { ...base.recoil },
    ads: { ...base.ads },
    reload: { ...base.reload },
    switch: { ...base.switch },
    sprint: { ...base.sprint },
  };
  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  if (patch.reducedMotion !== undefined) next.reducedMotion = patch.reducedMotion;
  if (patch.reducedMotionScale !== undefined) next.reducedMotionScale = patch.reducedMotionScale;
  if (patch.muzzleFlashSeconds !== undefined) next.muzzleFlashSeconds = patch.muzzleFlashSeconds;
  if (patch.bob) Object.assign(next.bob, patch.bob);
  if (patch.sway) Object.assign(next.sway, patch.sway);
  if (patch.recoil) Object.assign(next.recoil, patch.recoil);
  if (patch.ads) Object.assign(next.ads, patch.ads);
  if (patch.reload) Object.assign(next.reload, patch.reload);
  if (patch.switch) Object.assign(next.switch, patch.switch);
  if (patch.sprint) Object.assign(next.sprint, patch.sprint);
  return next;
}

export interface WeaponAnimationInput {
  /** Frame delta in seconds (clamped by caller). */
  dt: number;
  /** Local horizontal movement speed (m/s). */
  speed?: number;
  sprinting?: boolean;
  /** Mouse look delta since last frame in radians (not multiplied by dt). */
  lookDeltaYaw?: number;
  lookDeltaPitch?: number;
  /** Server-authoritative reload state + optional duration from weapon config. */
  reloading?: boolean;
  reloadDuration?: number;
  /** Server-authoritative switch state + optional duration from weapon config. */
  switching?: boolean;
  switchDuration?: number;
  reducedMotion?: boolean;
}

export interface WeaponAnimationPose {
  /** FOV scale relative to hip base FOV (1 at hip, ads.fovScale at ADS). */
  fovScale: number;
  adsBlend: number;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  bobPhase: number;
  bobAmount: number;
  recoil: { back: number; up: number; pitch: number; roll: number; yaw: number };
  sway: { yaw: number; pitch: number };
  reloadProgress: number;
  reloadBlend: number;
  switchProgress: number;
  switchBlend: number;
  sprintBlend: number;
  muzzleFlash: number;
  effectiveScale: number;
}

export interface WeaponAnimationDebug {
  config: WeaponAnimationConfig;
  aiming: boolean;
  adsBlend: number;
  fovScale: number;
  bobPhase: number;
  bobAmount: number;
  recoil: { back: number; up: number; pitch: number; roll: number; yaw: number };
  sway: { yaw: number; pitch: number };
  reloadProgress: number;
  reloadBlend: number;
  switchProgress: number;
  switchBlend: number;
  sprintBlend: number;
  muzzleFlash: number;
  effectiveScale: number;
  shotCount: number;
  switchCount: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function expSmooth(current: number, target: number, rate: number, dt: number): number {
  const k = 1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt));
  return current + (target - current) * k;
}

export class WeaponAnimator {
  private config: WeaponAnimationConfig;
  private aiming = false;
  private adsTime = 0;
  private bobPhase = 0;
  private bobAmount = 0;
  private swayYaw = 0;
  private swayPitch = 0;
  private recoilBack = 0;
  private recoilUp = 0;
  private recoilPitch = 0;
  private recoilRoll = 0;
  private recoilYaw = 0;
  private recoilShot = 0;
  private reloading = false;
  private reloadElapsed = 0;
  private reloadProgress = 0;
  private reloadBlend = 0;
  private reloadWeight = 0;
  private serverSwitchSeen = false;
  private switchElapsed = 0;
  private switchProgress = 0;
  private switchBlend = 0;
  private switchDurationOverride: number | null = null;
  private sprintBlend = 0;
  private muzzleFlash = 0;
  private shotCount = 0;
  private switchCount = 0;
  private fireCount = 0;

  constructor(config?: WeaponAnimationConfigPatch) {
    this.config = mergeWeaponAnimationConfig(createDefaultWeaponAnimationConfig(), config);
  }

  get animationConfig(): WeaponAnimationConfig {
    return this.config;
  }

  setConfig(patch: WeaponAnimationConfigPatch): void {
    this.config = mergeWeaponAnimationConfig(this.config, patch);
    if (!this.config.enabled) {
      this.snapAiming(this.aiming);
      this.clearOffsets();
    }
  }

  setReducedMotion(reduced: boolean): void {
    this.config.reducedMotion = reduced;
  }

  setAiming(aiming: boolean, immediate = false): void {
    this.aiming = aiming;
    if (immediate || !this.config.enabled) {
      this.adsTime = aiming ? this.config.ads.transitionSeconds : 0;
    }
  }

  get aimingDownSights(): boolean {
    return this.aiming;
  }

  snapAiming(aiming: boolean): void {
    this.aiming = aiming;
    this.adsTime = aiming ? this.config.ads.transitionSeconds : 0;
  }

  /** Trigger local fire kick (called on local fire input; purely visual). */
  triggerFire(strength = 1): void {
    const flashSeconds = Math.max(0.01, this.config.muzzleFlashSeconds);
    if (!this.config.enabled) {
      this.muzzleFlash = flashSeconds;
      return;
    }
    const s = Math.max(0, strength);
    this.fireCount += 1;
    this.shotCount += 1;
    const r = this.config.recoil;
    this.recoilBack = clamp(this.recoilBack + r.back * s, 0, r.maxBack);
    this.recoilUp = clamp(this.recoilUp + r.up * s, 0, r.maxBack);
    this.recoilPitch = clamp(this.recoilPitch + r.pitch * s, 0, r.maxPitch);
    this.recoilRoll = clamp(this.recoilRoll + r.roll * s * ((this.fireCount % 2) * 2 - 1), -0.12, 0.12);
    this.recoilYaw = clamp(this.recoilYaw + r.yaw * s * (this.fireCount % 2 === 0 ? 1 : -1), -0.06, 0.06);
    this.recoilShot = this.fireCount;
    this.muzzleFlash = flashSeconds;
  }

  /** Called when the local player switches weapons (starts lower/raise curve). */
  notifyWeaponChanged(durationSeconds?: number): void {
    this.switchCount += 1;
    this.switchElapsed = 0;
    this.switchProgress = 0;
    this.switchBlend = 1;
    this.switchDurationOverride =
      durationSeconds && durationSeconds > 0 ? durationSeconds : null;
    this.recoilBack = 0;
    this.recoilUp = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.recoilYaw = 0;
  }

  /** Debug/visual-check helper: run the reload curve once for a duration. */
  debugTriggerReload(durationSeconds?: number): void {
    this.reloading = true;
    this.reloadElapsed = 0;
    this.reloadProgress = 0;
    if (durationSeconds && durationSeconds > 0) {
      this.reloadDurationOverride = durationSeconds;
    }
  }

  private reloadDurationOverride: number | null = null;

  reset(): void {
    this.aiming = false;
    this.adsTime = 0;
    this.bobPhase = 0;
    this.bobAmount = 0;
    this.clearOffsets();
    this.reloading = false;
    this.reloadElapsed = 0;
    this.reloadProgress = 0;
    this.reloadBlend = 0;
    this.reloadWeight = 0;
    this.reloadDurationOverride = null;
    this.serverSwitchSeen = false;
    this.switchElapsed = 0;
    this.switchProgress = 0;
    this.switchBlend = 0;
    this.switchDurationOverride = null;
    this.sprintBlend = 0;
    this.muzzleFlash = 0;
    this.shotCount = 0;
    this.switchCount = 0;
    this.fireCount = 0;
  }

  private clearOffsets(): void {
    this.bobAmount = 0;
    this.swayYaw = 0;
    this.swayPitch = 0;
    this.recoilBack = 0;
    this.recoilUp = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.recoilYaw = 0;
    this.reloadBlend = 0;
    this.reloadWeight = 0;
    this.reloadProgress = 0;
    this.switchBlend = 0;
    this.switchProgress = 0;
    this.sprintBlend = 0;
  }

  private effectiveScale(reducedOverride?: boolean): number {
    if (!this.config.enabled) return 0;
    const reduced = reducedOverride ?? this.config.reducedMotion;
    return reduced ? this.config.reducedMotionScale : 1;
  }

  private updateAds(dt: number): void {
    const duration = Math.max(this.config.ads.transitionSeconds, 1e-4);
    if (!this.config.enabled) {
      this.adsTime = this.aiming ? duration : 0;
    } else {
      const target = this.aiming ? duration : 0;
      const step = dt;
      if (this.adsTime < target) this.adsTime = Math.min(target, this.adsTime + step);
      else if (this.adsTime > target) this.adsTime = Math.max(target, this.adsTime - step);
    }
  }

  private updateReload(dt: number, input: WeaponAnimationInput): void {
    const serverReloading = Boolean(input.reloading);
    if (this.reloading && !serverReloading && this.reloadDurationOverride === null) {
      // Server confirmed reload finished/cancelled; fade out the curve.
      this.reloading = false;
    }
    if (serverReloading && !this.reloading) {
      this.reloading = true;
      this.reloadElapsed = 0;
      this.reloadProgress = 0;
    }
    if (this.reloading) {
      const duration =
        this.reloadDurationOverride ??
        (input.reloadDuration && input.reloadDuration > 0
          ? input.reloadDuration
          : this.config.reload.duration);
      this.reloadElapsed += Math.max(0, dt);
      this.reloadProgress = clamp(this.reloadElapsed / Math.max(duration, 1e-3), 0, 1);
      if (this.reloadDurationOverride !== null && this.reloadElapsed >= duration) {
        this.reloading = false;
        this.reloadDurationOverride = null;
        this.reloadProgress = 0;
      } else if (this.reloadProgress >= 1) {
        // Hold at the end until the server clears the reloading flag.
        this.reloadProgress = 1;
      }
    }
    const targetWeight = this.reloading ? 1 : 0;
    this.reloadWeight = expSmooth(this.reloadWeight, targetWeight, 18, dt);
    if (!this.reloading && this.reloadWeight < 0.001) {
      this.reloadWeight = 0;
      this.reloadProgress = 0;
    }
    this.reloadBlend = smoothstep(clamp(this.reloadProgress, 0, 1)) * this.reloadWeight;
  }

  private updateSwitch(dt: number, input: WeaponAnimationInput): void {
    const serverSwitching = Boolean(input.switching);
    if (serverSwitching && !this.serverSwitchSeen) {
      this.serverSwitchSeen = true;
      this.switchCount += 1;
      this.switchElapsed = 0;
      this.switchProgress = 0;
      this.switchBlend = 1;
    }
    if (!serverSwitching) this.serverSwitchSeen = false;
    const duration =
      this.switchDurationOverride ??
      (input.switchDuration && input.switchDuration > 0
        ? input.switchDuration
        : this.config.switch.duration);
    if (this.switchElapsed < duration) {
      this.switchElapsed = Math.min(duration, this.switchElapsed + Math.max(0, dt));
      this.switchProgress = clamp(this.switchElapsed / Math.max(duration, 1e-3), 0, 1);
      if (this.switchProgress >= 1) {
        this.switchDurationOverride = null;
        this.switchProgress = 1;
        this.switchBlend = 0;
      } else {
        this.switchBlend = Math.sin(Math.PI * this.switchProgress);
      }
    } else {
      this.switchProgress = 1;
      this.switchBlend = 0;
    }
  }

  update(input: WeaponAnimationInput): WeaponAnimationPose {
    const dt = clamp(input.dt, 0, 0.1);
    if (input.reducedMotion !== undefined) this.config.reducedMotion = input.reducedMotion;
    const scale = this.effectiveScale();
    this.updateAds(dt);

    // --- Bob (movement-driven, frequency scales with speed) ---
    const bobCfg = this.config.bob;
    const speed = Math.max(0, input.speed ?? 0);
    const speedFactor =
      speed <= 0.05 ? 0 : clamp(speed / Math.max(bobCfg.maxSpeed, 0.01), 0, 1) * (input.sprinting ? bobCfg.sprintScale : 1);
    this.bobAmount = expSmooth(this.bobAmount, speedFactor, 10, dt);
    if (this.bobAmount > 0.001 && dt > 0) {
      this.bobPhase += dt * bobCfg.frequency * (0.7 + 0.5 * Math.min(1.5, speedFactor));
      if (this.bobPhase > Math.PI * 200) this.bobPhase -= Math.PI * 200;
    } else if (this.bobAmount <= 0.001) {
      this.bobPhase = 0;
    }

    // --- Sway (mouse inertia, frame-rate independent smoothing) ---
    const swayCfg = this.config.sway;
    const swayScale = scale * (1 - 0.55 * this.adsFovBlend());
    let targetYaw = 0;
    let targetPitch = 0;
    if (dt > 0) {
      const yawRate = (input.lookDeltaYaw ?? 0) / dt;
      const pitchRate = (input.lookDeltaPitch ?? 0) / dt;
      targetYaw =
        -clamp(yawRate / Math.max(swayCfg.maxRate, 0.01), -1, 1) * swayCfg.maxYaw * swayScale;
      targetPitch =
        -clamp(pitchRate / Math.max(swayCfg.maxRate, 0.01), -1, 1) * swayCfg.maxPitch * swayScale;
    }
    this.swayYaw = expSmooth(this.swayYaw, targetYaw, swayCfg.smoothing, dt);
    this.swayPitch = expSmooth(this.swayPitch, targetPitch, swayCfg.smoothing, dt);
    if (Math.abs(this.swayYaw) < 1e-5) this.swayYaw = 0;
    if (Math.abs(this.swayPitch) < 1e-5) this.swayPitch = 0;

    // --- Recoil kick decay ---
    const recoilCfg = this.config.recoil;
    const decay = Math.exp(-recoilCfg.recovery * dt);
    this.recoilBack *= decay;
    this.recoilUp *= decay;
    this.recoilPitch *= decay;
    this.recoilRoll *= decay;
    this.recoilYaw *= decay;
    if (Math.abs(this.recoilBack) < 1e-6) this.recoilBack = 0;
    if (Math.abs(this.recoilUp) < 1e-6) this.recoilUp = 0;
    if (Math.abs(this.recoilPitch) < 1e-6) this.recoilPitch = 0;
    if (Math.abs(this.recoilRoll) < 1e-6) this.recoilRoll = 0;
    if (Math.abs(this.recoilYaw) < 1e-6) this.recoilYaw = 0;
    if (this.recoilShot !== this.fireCount) this.recoilShot = this.fireCount;

    this.updateReload(dt, input);
    this.updateSwitch(dt, input);
    // Sprint posture: lowers/tilts weapon while sprinting (not while aiming/reloading).
    const sprintTarget =
      input.sprinting && !this.aiming && !this.reloading && this.config.enabled ? 1 : 0;
    this.sprintBlend = expSmooth(
      this.sprintBlend,
      sprintTarget,
      Math.max(0.01, this.config.sprint.rate),
      dt,
    );
    if (this.sprintBlend < 1e-4) this.sprintBlend = 0;
    this.muzzleFlash = Math.max(0, this.muzzleFlash - dt);

    return this.buildPose();
  }

  private buildPose(): WeaponAnimationPose {
    const scale = this.effectiveScale();
    const adsBlend = this.adsFovBlend();
    const bobScale = scale * (this.adsBlendFactor() > 0.01 ? 1 - 0.65 * this.adsBlendFactor() : 1);
    const bobCfg = this.config.bob;
    const bobPos = {
      x: Math.sin(this.bobPhase) * bobCfg.lateral * this.bobAmount * bobScale,
      y: Math.sin(this.bobPhase * 2) * bobCfg.vertical * this.bobAmount * bobScale,
      z: 0,
    };
    const bobRoll = Math.sin(this.bobPhase) * bobCfg.roll * this.bobAmount * bobScale;
    const swayCfg = this.config.sway;
    const recoilCfg = this.config.recoil;
    void recoilCfg;
    const recoilMul = scale;
    const reloadCfg = this.config.reload;
    const switchCfg = this.config.switch;
    const reloadPhase = this.reloadProgress;
    const reloadWeight = this.reloadWeight * scale;
    const reloadCurve = Math.sin(Math.PI * clamp(reloadPhase, 0, 1)) * reloadWeight;
    const reloadRoll = Math.sin(2 * Math.PI * clamp(reloadPhase, 0, 1)) * reloadWeight;
    const reloadDip = reloadCurve * reloadCfg.dip;
    const reloadBack = reloadCurve * reloadCfg.back;
    const reloadRollRad = reloadRoll * reloadCfg.roll;
    const reloadPitch = reloadCurve * reloadCfg.pitch;
    const switchCurve = this.switchBlend * scale;
    const switchLower = switchCurve * switchCfg.lower;
    const switchRollRad = switchCurve * switchCfg.roll;
    const switchBack = switchCurve * switchCfg.back;
    const sprintCfg = this.config.sprint;
    const sprintCurve = this.sprintBlend * scale;
    const sprintLower = sprintCurve * sprintCfg.lower;
    const sprintRoll = sprintCurve * sprintCfg.roll;
    const sprintPitch = sprintCurve * sprintCfg.pitch;
    return {
      fovScale: 1 + (this.config.ads.fovScale - 1) * adsBlend,
      adsBlend,
      position: {
        x:
          bobPos.x +
          this.swayYaw * swayCfg.positionX +
          this.recoilYaw * 0.04,
        y:
          bobPos.y +
          this.swayPitch * swayCfg.positionY +
          this.recoilUp * recoilMul -
          reloadDip -
          switchLower -
          sprintLower,
        z:
          this.recoilBack * recoilMul +
          reloadBack +
          switchBack,
      },
      rotation: {
        x:
          this.recoilPitch * recoilMul +
          reloadPitch -
          this.swayPitch * swayCfg.rotation -
          sprintPitch,
        y: this.swayYaw * swayCfg.rotation + this.recoilYaw * 0.35,
        z:
          bobRoll +
          this.recoilRoll * recoilMul +
          reloadRollRad +
          switchRollRad -
          sprintRoll,
      },
      bobPhase: this.bobPhase,
      bobAmount: this.bobAmount,
      recoil: {
        back: this.recoilBack * recoilMul,
        up: this.recoilUp * recoilMul,
        pitch: this.recoilPitch * recoilMul,
        roll: this.recoilRoll * recoilMul,
        yaw: this.recoilYaw * recoilMul,
      },
      sway: { yaw: this.swayYaw, pitch: this.swayPitch },
      reloadProgress: this.reloadProgress,
      reloadBlend: this.reloadBlend,
      switchProgress: this.switchProgress,
      switchBlend: this.switchBlend,
      sprintBlend: this.sprintBlend,
      muzzleFlash: this.muzzleFlash,
      effectiveScale: scale,
    };
  }

  private adsBlendFactor(): number {
    const duration = Math.max(this.config.ads.transitionSeconds, 1e-4);
    return smoothstep(clamp(this.adsTime / duration, 0, 1));
  }

  private adsFovBlend(): number {
    const duration = Math.max(this.config.ads.transitionSeconds, 1e-4);
    return smoothstep(clamp(this.adsTime / duration, 0, 1));
  }

  getPose(): WeaponAnimationPose {
    return this.buildPose();
  }

  getDebug(): WeaponAnimationDebug {
    const pose = this.getPose();
    return {
      config: this.config,
      aiming: this.aiming,
      adsBlend: pose.adsBlend,
      fovScale: pose.fovScale,
      bobPhase: pose.bobPhase,
      bobAmount: pose.bobAmount,
      recoil: pose.recoil,
      sway: pose.sway,
      reloadProgress: pose.reloadProgress,
      reloadBlend: pose.reloadBlend,
      switchProgress: pose.switchProgress,
      switchBlend: pose.switchBlend,
      sprintBlend: pose.sprintBlend,
      muzzleFlash: pose.muzzleFlash,
      effectiveScale: pose.effectiveScale,
      shotCount: this.shotCount,
      switchCount: this.switchCount,
    };
  }
}
