import {
  BoxGeometry,
  type BufferGeometry,
  CylinderGeometry,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  OctahedronGeometry,
} from 'three';

function createWeaponMaterials() {
  return {
    receiver: new MeshStandardMaterial({ color: 0x252a2d, metalness: 0.65, roughness: 0.42 }),
    accent: new MeshStandardMaterial({ color: 0x59615f, metalness: 0.5, roughness: 0.5 }),
    grip: new MeshStandardMaterial({ color: 0x17191b, roughness: 0.82 }),
    muzzleFlash: new MeshBasicMaterial({ color: 0xffe29a, transparent: true, opacity: 0.9 }),
  };
}

/**
 * 第一人称低模步枪。所有部件由基础几何体构建，作为 CC0 GLB 接入前的可替换兜底。
 */
export function createFirstPersonWeapon(): Group {
  const materials = createWeaponMaterials();
  const weapon = new Group();
  weapon.name = 'first-person-weapon';
  weapon.position.set(0.34, -0.31, -0.62);
  weapon.rotation.set(-0.08, -0.15, 0);

  const receiver = new Mesh(new BoxGeometry(0.16, 0.15, 0.48), materials.receiver);
  receiver.name = 'receiver';
  weapon.add(receiver);

  const barrel = new Mesh(new CylinderGeometry(0.027, 0.027, 0.52, 8), materials.accent);
  barrel.name = 'barrel';
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.02, -0.45);
  weapon.add(barrel);

  const sight = new Mesh(new BoxGeometry(0.055, 0.05, 0.1), materials.accent);
  sight.name = 'sight';
  sight.position.set(0, 0.105, -0.08);
  weapon.add(sight);

  const magazine = new Mesh(new BoxGeometry(0.09, 0.2, 0.14), materials.grip);
  magazine.name = 'magazine';
  magazine.position.set(0, -0.16, 0.08);
  magazine.rotation.x = -0.25;
  weapon.add(magazine);

  const grip = new Mesh(new BoxGeometry(0.08, 0.2, 0.1), materials.grip);
  grip.name = 'grip';
  grip.position.set(0, -0.16, 0.22);
  grip.rotation.x = -0.32;
  weapon.add(grip);

  const muzzleFlash = new Mesh(new OctahedronGeometry(0.09, 0), materials.muzzleFlash);
  muzzleFlash.name = 'muzzle-flash';
  muzzleFlash.position.set(0, 0.02, -0.73);
  muzzleFlash.scale.set(0.6, 0.6, 1.8);
  muzzleFlash.visible = false;
  weapon.add(muzzleFlash);

  setFirstPersonWeaponType(weapon, 'rifle');

  return weapon;
}

/** 以同一套低模部件表达步枪、冲锋枪和手枪，避免为原型引入重复模型。 */
export function setFirstPersonWeaponType(weapon: Group, weaponId: string): void {
  weapon.userData.weaponId = weaponId;
  if (weaponId === 'pistol') {
    weapon.scale.set(0.7, 0.8, 0.56);
    return;
  }
  if (weaponId === 'smg') {
    weapon.scale.set(0.86, 0.9, 0.76);
    return;
  }
  weapon.scale.set(1, 1, 1);
}

/** 用本地 CC0 GLB 替换程序化枪身；闪光节点继续由运行时控制。 */
export function setFirstPersonWeaponAsset(weapon: Group, source?: Object3D): void {
  const existing = weapon.getObjectByName('asset-weapon');
  if (existing) weapon.remove(existing);

  for (const child of weapon.children) {
    if (child.name !== 'muzzle-flash') child.visible = !source;
  }
  if (!source) return;

  const asset = source.clone(true);
  asset.name = 'asset-weapon';
  const scale = getAssetScale(weapon.userData.weaponId);
  // Quaternius 枪械源模型沿 +X 指向，需旋转至相机局部 -Z。
  asset.scale.setScalar(scale);
  asset.rotation.set(0, Math.PI / 2, 0);
  asset.position.set(0, -0.02, 0);
  asset.traverse((object) => { object.userData.sharedAsset = true; });
  weapon.add(asset);
}

function getAssetScale(weaponId: unknown): number {
  if (weaponId === 'pistol') return 0.35;
  if (weaponId === 'smg') return 0.2;
  return 0.18;
}

/** 根据移动和 ADS 状态给武器加轻量呼吸/步行摆动。 */
export function updateFirstPersonWeapon(weapon: Group, elapsed: number, moving: boolean, adsProgress: number): void {
  const bob = moving ? Math.sin(elapsed * 10) * 0.014 : Math.sin(elapsed * 2) * 0.003;
  const adsBlend = Math.max(0, Math.min(1, adsProgress));
  weapon.position.set(0.34 * (1 - adsBlend), -0.31 + bob, -0.62 + adsBlend * 0.18);
  weapon.rotation.set(-0.08 + bob * 0.8, -0.15 * (1 - adsBlend), bob * 0.6);
  const muzzleFlash = weapon.getObjectByName('muzzle-flash');
  if (muzzleFlash) muzzleFlash.visible = elapsed < (weapon.userData.muzzleFlashUntil ?? 0);
}

/** 显示一帧短促枪口闪光，由固定时间步比赛时间驱动。 */
export function triggerMuzzleFlash(weapon: Group, elapsed: number): void {
  weapon.userData.muzzleFlashUntil = elapsed + 0.05;
}

/** 释放武器自身创建的几何和材质；调用方负责先将其从相机移除。 */
export function disposeFirstPersonWeapon(weapon: Group): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  weapon.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    if (object.userData.sharedAsset) return;
    geometries.add(object.geometry);
    const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of meshMaterials) materials.add(material);
  });
  weapon.clear();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}
