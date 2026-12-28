/**
 * 地图布局纯数据（技术方案 §6）。
 * 单一数据源，T3 world-builder 与 T7 navmesh 复用。
 */

import { type AABB, type Vec3, vec3, aabb } from '../core/engine/math';

export interface StaticBox {
  id: string;
  aabb: AABB;
  destructible: boolean;
  /** T8 pre-fractured 碎块定义（仅 destructible 盒有效） */
  fractures?: AABB[];
}

export interface WorldLayout {
  size: number;                      // 地图边长（米）
  ground: AABB;                      // 全局地面
  boxes: StaticBox[];                // 静态盒体
  controlPoints: Vec3[];             // 据点位置（3-4 个）
  spawnPoints: { team: 'blue' | 'red'; pos: Vec3 }[];
}

/** 400m × 400m 示范地图（20+ 盒体、3 据点） */
export const WORLD_LAYOUT: WorldLayout = {
  size: 400,
  ground: aabb(vec3(-200, -0.5, -200), vec3(200, 0, 200)),

  boxes: [
    // ── 中心区域掩体 ──
    { id: 'center-cover-1', aabb: aabb(vec3(-4, 0, -2), vec3(4, 2, 2)), destructible: true,
      fractures: [
        aabb(vec3(-4, 0, -2), vec3(0, 1, 0)), aabb(vec3(-4, 0, 0), vec3(0, 1, 2)),
        aabb(vec3(0, 0, -2), vec3(4, 1, 0)), aabb(vec3(0, 0, 0), vec3(4, 1, 2)),
        aabb(vec3(-4, 1, -2), vec3(0, 2, 0)), aabb(vec3(-4, 1, 0), vec3(0, 2, 2)),
        aabb(vec3(0, 1, -2), vec3(4, 2, 0)), aabb(vec3(0, 1, 0), vec3(4, 2, 2)),
      ],
    },
    { id: 'center-cover-2', aabb: aabb(vec3(-2, 0, -4), vec3(2, 2, 4)), destructible: false },

    // ── 四个方向建筑群（含可破坏外墙）──
    // 北
    { id: 'north-wall',    aabb: aabb(vec3(-20, 0, 98), vec3(20, 4, 100)),  destructible: false },
    { id: 'north-building',aabb: aabb(vec3(-8, 0, 80), vec3(8, 5, 95)),    destructible: false },
    // 南
    { id: 'south-wall',    aabb: aabb(vec3(-20, 0, -100), vec3(20, 4, -98)), destructible: false },
    { id: 'south-building',aabb: aabb(vec3(-8, 0, -95), vec3(8, 5, -80)),   destructible: false },
    // 东
    { id: 'east-wall',     aabb: aabb(vec3(98, 0, -20), vec3(100, 4, 20)),  destructible: false },
    { id: 'east-platform', aabb: aabb(vec3(85, 0, -10), vec3(95, 2, 10)),   destructible: false },
    // 西
    { id: 'west-wall',     aabb: aabb(vec3(-100, 0, -20), vec3(-98, 4, 20)), destructible: false },
    { id: 'west-platform', aabb: aabb(vec3(-95, 0, -10), vec3(-85, 2, 10)), destructible: false },

    // ── 散落掩体 ──
    ...[{ x: -60, z: -40 }, { x: 50, z: 30 }, { x: -70, z: 50 }, { x: 40, z: -60 }].map((p, i) => ({
      id: `crate-${i + 1}`,
      aabb: aabb(vec3(p.x - 1.5, 0, p.z - 1.5), vec3(p.x + 1.5, 1.5, p.z + 1.5)),
      destructible: true,
      fractures: [
        aabb(vec3(p.x - 1.5, 0, p.z - 1.5), vec3(p.x, 0.75, p.z)),
        aabb(vec3(p.x - 1.5, 0, p.z), vec3(p.x, 0.75, p.z + 1.5)),
        aabb(vec3(p.x, 0, p.z - 1.5), vec3(p.x + 1.5, 0.75, p.z)),
        aabb(vec3(p.x, 0, p.z), vec3(p.x + 1.5, 0.75, p.z + 1.5)),
        aabb(vec3(p.x - 1.5, 0.75, p.z - 1.5), vec3(p.x, 1.5, p.z)),
        aabb(vec3(p.x - 1.5, 0.75, p.z), vec3(p.x, 1.5, p.z + 1.5)),
        aabb(vec3(p.x, 0.75, p.z - 1.5), vec3(p.x + 1.5, 1.5, p.z)),
        aabb(vec3(p.x, 0.75, p.z), vec3(p.x + 1.5, 1.5, p.z + 1.5)),
      ],
    })),

    // ── 台阶/楼梯 ──
    { id: 'stairs-1-step1', aabb: aabb(vec3(-5, 0, 60), vec3(-1, 0.5, 64)), destructible: false },
    { id: 'stairs-1-step2', aabb: aabb(vec3(-5, 0.5, 58), vec3(-1, 1, 62)), destructible: false },
    { id: 'stairs-1-step3', aabb: aabb(vec3(-5, 1, 56), vec3(-1, 1.5, 60)), destructible: false },

    // ── 柱体/A 点掩体 ──
    ...[{ x: 70, z: 80 }, { x: 75, z: 75 }, { x: 80, z: 70 }, { x: 65, z: 85 }].map((p, i) => ({
      id: `pillar-a-${i + 1}`,
      aabb: aabb(vec3(p.x - 1, 0, p.z - 1), vec3(p.x + 1, 3, p.z + 1)),
      destructible: false,
    })),
  ],

  controlPoints: [
    vec3(0, 0, 0),      // A：中心广场
    vec3(80, 0, 60),    // B：东区
    vec3(-80, 0, -50),  // C：西区
  ],

  spawnPoints: [
    { team: 'blue', pos: vec3(-180, 0, -180) },
    { team: 'blue', pos: vec3(-170, 0, -170) },
    { team: 'blue', pos: vec3(-180, 0, -160) },
    { team: 'blue', pos: vec3(-160, 0, -180) },
    { team: 'red', pos: vec3(180, 0, 180) },
    { team: 'red', pos: vec3(170, 0, 170) },
    { team: 'red', pos: vec3(180, 0, 160) },
    { team: 'red', pos: vec3(160, 0, 180) },
  ],
};
