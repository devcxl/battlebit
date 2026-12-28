import reconJson from '../../../shared/data/recon.json';

export interface AirDroneClientConfig {
  id: string;
  displayName: string;
  gadgetId: string;
  numericId: number;
  maxDeployments: number;
  maxActivePerPlayer: number;
  cooldownSeconds: number;
  lifetimeSeconds: number;
  health: number;
  speed: number;
  verticalSpeed: number;
  turnRateRadPerSec: number;
  minAltitude: number;
  maxAltitude: number;
  maxDistanceFromOwner: number;
  collisionRadius: number;
  collisionHeight: number;
  scanEnabled: boolean;
  scanRadius: number;
  scanIntervalSeconds: number;
  scanMaxTargets: number;
  autoMark: boolean;
  detonateEnabled: boolean;
  detonateRadius: number;
  detonateDamage: number;
  detonateVehicleDamage: number;
  detonateOnExpire: boolean;
  audioSlot: string;
}

export interface MarkerBonusClientConfig {
  ttlMultiplier: number;
  cooldownMultiplier: number;
  maxPerPlayer: number;
  rangeMultiplier: number;
}

export interface ReconClientConfig {
  classes: { air_drone: string[]; marker_bonus: string[] };
  airDrone: AirDroneClientConfig;
  markerBonus: MarkerBonusClientConfig;
  sniperVehicle: {
    ammoType: string;
    useFalloff: boolean;
    dmrLightArmorDamage: number;
    dmrHeavyArmorDamage: number;
  };
}

export function loadReconClientConfig(): ReconClientConfig {
  const raw = reconJson as unknown as Partial<ReconClientConfig>;
  const d = raw.airDrone ?? ({} as Partial<AirDroneClientConfig>);
  const m = raw.markerBonus ?? ({} as Partial<MarkerBonusClientConfig>);
  return {
    classes: {
      air_drone: raw.classes?.air_drone ?? ['recon'],
      marker_bonus: raw.classes?.marker_bonus ?? ['recon'],
    },
    airDrone: {
      id: d.id ?? 'air_drone',
      displayName: d.displayName ?? '空中无人机',
      gadgetId: d.gadgetId ?? 'air_drone',
      numericId: d.numericId ?? 250,
      maxDeployments: d.maxDeployments ?? 2,
      maxActivePerPlayer: d.maxActivePerPlayer ?? 1,
      cooldownSeconds: d.cooldownSeconds ?? 5,
      lifetimeSeconds: d.lifetimeSeconds ?? 30,
      health: d.health ?? 60,
      speed: d.speed ?? 9,
      verticalSpeed: d.verticalSpeed ?? 4,
      turnRateRadPerSec: d.turnRateRadPerSec ?? 2.2,
      minAltitude: d.minAltitude ?? 1.5,
      maxAltitude: d.maxAltitude ?? 25,
      maxDistanceFromOwner: d.maxDistanceFromOwner ?? 90,
      collisionRadius: d.collisionRadius ?? 0.35,
      collisionHeight: d.collisionHeight ?? 0.7,
      scanEnabled: d.scanEnabled ?? true,
      scanRadius: d.scanRadius ?? 22,
      scanIntervalSeconds: d.scanIntervalSeconds ?? 0.5,
      scanMaxTargets: d.scanMaxTargets ?? 8,
      autoMark: d.autoMark ?? true,
      detonateEnabled: d.detonateEnabled ?? true,
      detonateRadius: d.detonateRadius ?? 6,
      detonateDamage: d.detonateDamage ?? 70,
      detonateVehicleDamage: d.detonateVehicleDamage ?? 80,
      detonateOnExpire: d.detonateOnExpire ?? false,
      audioSlot: d.audioSlot ?? 'drone_scan',
    },
    markerBonus: {
      ttlMultiplier: m.ttlMultiplier ?? 1.5,
      cooldownMultiplier: m.cooldownMultiplier ?? 0.5,
      maxPerPlayer: m.maxPerPlayer ?? 6,
      rangeMultiplier: m.rangeMultiplier ?? 1.5,
    },
    sniperVehicle: {
      ammoType: raw.sniperVehicle?.ammoType ?? 'sniper',
      useFalloff: raw.sniperVehicle?.useFalloff ?? true,
      dmrLightArmorDamage: raw.sniperVehicle?.dmrLightArmorDamage ?? 0,
      dmrHeavyArmorDamage: raw.sniperVehicle?.dmrHeavyArmorDamage ?? 0,
    },
  };
}

export function reconClassAllowed(classId: string, list: string[]): boolean {
  return list.some((id) => id.toLowerCase() === classId.toLowerCase());
}

export function reconReasonLabel(reason: string): string {
  switch (reason) {
    case 'invalid_input':
      return '非法控制输入';
    case 'invalid_action':
      return '非法操作';
    case 'invalid_equipment':
      return '仅侦察兵携带 Air Drone 时可用';
    case 'cooldown':
      return '冷却中';
    case 'no_uses':
      return '无人机次数已耗尽';
    case 'limit_reached':
      return '同时仅可部署 1 架无人机';
    case 'no_drone':
      return '当前没有活动无人机';
    case 'disabled':
      return '当前配置未启用该功能';
    case 'dead':
      return '已阵亡/倒地';
    case 'riding':
      return '载具内不可操作无人机';
    case 'out_of_bounds':
      return '超出可玩边界';
    case 'unavailable':
      return '无人机不可用';
    default:
      return reason || '操作被拒绝';
  }
}
