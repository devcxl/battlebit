/**
 * 武器参数配置（技术方案 §8）。
 * 纯数据表，所有战斗数值在此定义，可单测。
 */

export interface WeaponConfig {
  id: string;
  name: string;
  damage: number;
  falloff: { far: number; multiplier: number };
  fireRate: number;             // 发/秒
  magSize: number;
  reserveAmmo: number;
  reloadTime: number;           // 秒
  spread: { hip: number; ads: number };  // 弧度
  adsSpeed: number;             // 开镜耗时（ms）
  moveSpeedMultiplier: { hip: number; ads: number };
}

export const WEAPONS: Record<string, WeaponConfig> = {
  rifle: {
    id: 'rifle',
    name: '步枪',
    damage: 34,
    falloff: { far: 40, multiplier: 0.6 },
    fireRate: 10,
    magSize: 30,
    reserveAmmo: 120,
    reloadTime: 2.2,
    spread: { hip: 0.04, ads: 0.012 },
    adsSpeed: 200,
    moveSpeedMultiplier: { hip: 1, ads: 0.6 },
  },
  smg: {
    id: 'smg',
    name: '冲锋枪',
    damage: 24,
    falloff: { far: 30, multiplier: 0.5 },
    fireRate: 15,
    magSize: 32,
    reserveAmmo: 128,
    reloadTime: 1.8,
    spread: { hip: 0.05, ads: 0.015 },
    adsSpeed: 160,
    moveSpeedMultiplier: { hip: 1, ads: 0.72 },
  },
  pistol: {
    id: 'pistol',
    name: '手枪',
    damage: 30,
    falloff: { far: 30, multiplier: 0.6 },
    fireRate: 6,
    magSize: 15,
    reserveAmmo: 60,
    reloadTime: 1.2,
    spread: { hip: 0.06, ads: 0.02 },
    adsSpeed: 120,
    moveSpeedMultiplier: { hip: 1, ads: 0.8 },
  },
};

export const DEFAULT_WEAPONS = ['rifle', 'smg', 'pistol'] as const;
