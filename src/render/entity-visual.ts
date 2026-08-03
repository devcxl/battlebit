/**
 * 实体可视化（技术方案 §4.1）。
 * 玩家胶囊体 + 色块风格（BattleBit 风格）。
 */

import { Group, Material, Mesh, CylinderGeometry, MeshBasicMaterial } from 'three';
import { PLAYER_HEIGHT, PLAYER_RADIUS } from '../core/physics/collision';

const PLAYER_COLOR = 0x4477cc; // 蓝色玩家
const BOT_ENEMY_COLOR = 0xcc4444; // 红色敌方
const BOT_ALLY_COLOR = 0x44cc44; // 绿色友方

export function createPlayerVisual(): Group {
  return createCapsule(PLAYER_HEIGHT, PLAYER_RADIUS, PLAYER_COLOR);
}

export function createBotVisual(team: 'red' | 'blue'): Group {
  const color = team === 'red' ? BOT_ENEMY_COLOR : BOT_ALLY_COLOR;
  return createCapsule(PLAYER_HEIGHT, PLAYER_RADIUS, color);
}

function createCapsule(height: number, radius: number, color: number): Group {
  const group = new Group();

  // 身体（圆柱）
  const bodyGeo = new CylinderGeometry(radius, radius, height * 0.7, 8);
  const bodyMat = new MeshBasicMaterial({ color });
  const body = new Mesh(bodyGeo, bodyMat);
  body.position.y = height * 0.5 + 0.2;
  group.add(body);

  // 头（小球）
  const headGeo = new CylinderGeometry(radius * 0.6, radius * 0.6, radius * 1.2, 8);
  const head = new Mesh(headGeo, bodyMat);
  head.position.y = height - radius * 0.3;
  group.add(head);

  return group;
}

/** 释放实体可视对象拥有的网格几何和材质。 */
export function disposeEntityVisual(visual: Group): void {
  const geometries = new Set<CylinderGeometry>();
  const materials = new Set<Material>();
  visual.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    geometries.add(object.geometry as CylinderGeometry);
    const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of meshMaterials) materials.add(material);
  });
  visual.clear();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}
