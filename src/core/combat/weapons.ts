/**
 * 武器状态机（技术方案 §8）。
 * 开火/换弹/切枪/ADS，全自动连发。
 */

import { WeaponConfig, WEAPONS } from '../../config/weapons';

export type WeaponState = 'idle' | 'firing' | 'reloading';

export class WeaponController {
  config: WeaponConfig;
  magAmmo: number;
  reserveAmmo: number;
  ads = false;
  state: WeaponState = 'idle';
  reloadTimer = 0;
  fireCooldown = 0;
  adsTimer = 0;

  private currentWeaponId: string;

  constructor(weaponId: string) {
    this.currentWeaponId = weaponId;
    this.config = WEAPONS[weaponId];
    this.magAmmo = this.config.magSize;
    this.reserveAmmo = this.config.reserveAmmo;
  }

  /** 按住开火（全自动），返回是否射出一发 */
  update(dt: number, fireHeld: boolean): boolean {
    this.fireCooldown = Math.max(0, this.fireCooldown - dt);

    if (this.state === 'reloading') {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) this.finishReload();
      return false;
    }

    if (this.state === 'firing' && !fireHeld) {
      this.state = 'idle';
    }

    if (fireHeld && this.fireCooldown <= 0 && this.magAmmo > 0 && this.state !== 'reloading') {
      this.magAmmo--;
      this.fireCooldown = 1 / this.config.fireRate;
      this.state = 'firing';
      if (this.magAmmo <= 0) {
        this.startReload();
      }
      return true;
    }

    return false;
  }

  /** 开始换弹（可被切换武器打断） */
  startReload(): void {
    if (this.state === 'reloading' || this.reserveAmmo <= 0) return;
    if (this.magAmmo === this.config.magSize) return;
    this.state = 'reloading';
    this.reloadTimer = this.config.reloadTime;
  }

  /** 完成换弹 */
  private finishReload(): void {
    const needed = this.config.magSize - this.magAmmo;
    const available = Math.min(needed, this.reserveAmmo);
    this.magAmmo += available;
    this.reserveAmmo -= available;
    this.state = 'idle';
  }

  /** 打断换弹（切枪时调用） */
  cancelReload(): void {
    if (this.state === 'reloading') {
      this.state = 'idle';
      this.reloadTimer = 0;
    }
  }

  /** 切换武器 */
  switchWeapon(weaponId: string): WeaponController {
    this.cancelReload();
    return new WeaponController(weaponId);
  }

  /** 获取当前散布（弧度） */
  get spread(): number {
    return this.ads ? this.config.spread.ads : this.config.spread.hip;
  }

  /** 获取当前移速倍率 */
  get moveMultiplier(): number {
    return this.ads
      ? this.config.moveSpeedMultiplier.ads
      : this.config.moveSpeedMultiplier.hip;
  }

  get weaponId(): string {
    return this.currentWeaponId;
  }
}
