import { sampleHeight, type RenderPackage } from './world-package';
import type { CameraPreset } from './stats';

/**
 * 由渲染包生成关键机位预设（供调试 UI 与视觉检查清单使用）。
 * 机位基于渲染包的地形尺寸/高度场/据点/出生区推导，适配任意尺寸地图；
 * 旧 400m 图保留既有地标机位以兼容回归检查清单。
 */
export function buildCameraPresets(pkg: RenderPackage): CameraPreset[] {
  const size = pkg.terrain.size;
  const presets: CameraPreset[] = [
    {
      id: 'overview',
      label: '全图鸟瞰',
      position: [0, size * 0.475, size * 0.8],
      target: [0, 0, 0],
      fov: 55,
    },
    {
      id: 'overview-top',
      label: '高空俯视',
      position: [0, size * 0.95, size * 0.1],
      target: [0, 0, 0],
      fov: 55,
    },
  ];

  if (pkg.mapId === 'training-400m') {
    presets.push(
      {
        id: 'center',
        label: '中心广场（A 点）',
        position: [0, 14, -34],
        target: [0, 2, 0],
        fov: 60,
      },
      {
        id: 'north',
        label: '北侧建筑/墙',
        position: [26, 18, 56],
        target: [0, 2, 93],
        fov: 60,
      },
      {
        id: 'south',
        label: '南侧建筑/墙',
        position: [-26, 18, -56],
        target: [0, 2, -93],
        fov: 60,
      },
      {
        id: 'east',
        label: '东侧平台/墙',
        position: [48, 16, -34],
        target: [93, 1, 0],
        fov: 60,
      },
      {
        id: 'west',
        label: '西侧平台/墙',
        position: [-48, 16, 34],
        target: [-93, 1, 0],
        fov: 60,
      },
      {
        id: 'stairs',
        label: '楼梯与散落箱',
        position: [-4, 9, 82],
        target: [-3, 1, 60],
        fov: 60,
      },
    );
  } else {
    const centerHeight = sampleHeight(pkg.terrain, 0, 0);
    presets.push({
      id: 'center',
      label: '地图中心',
      position: [0, centerHeight + Math.max(14, size * 0.02), -Math.max(34, size * 0.09)],
      target: [0, centerHeight + 2, 0],
      fov: 60,
    });
  }

  const centerHeight = sampleHeight(pkg.terrain, 0, 0);
  const spawnLift = Math.max(12, size * 0.02);
  for (const zone of pkg.spawnZones) {
    const point = zone.points[0] ?? zone.min;
    const ground = sampleHeight(pkg.terrain, point[0], point[2]);
    const teamLabel = zone.team === 'blue' ? '蓝方出生区' : '红方出生区';
    presets.push({
      id: `${zone.id}`,
      label: teamLabel,
      position: [point[0], ground + spawnLift, point[2]],
      target: [0, centerHeight + Math.max(2, size * 0.005), 0],
      fov: 60,
    });
  }

  for (const cp of pkg.controlPoints) {
    const [x, , z] = cp.position;
    const distanceToCenter = Math.hypot(x, z);
    if (distanceToCenter < 1) continue;
    const ground = sampleHeight(pkg.terrain, x, z);
    if (pkg.mapId === 'training-400m' && cp.id === 'B') {
      presets.push({
        id: 'cp-b',
        label: `据点 ${cp.name}`,
        position: [80, 18, 20],
        target: [74, 1, 76],
        fov: 60,
      });
      continue;
    }
    // 其余据点从朝地图中心方向后退一段距离作为观察机位
    const dirX = -x / distanceToCenter;
    const dirZ = -z / distanceToCenter;
    const distance = Math.max(cp.radius * 2.4, 36);
    const lift = Math.max(13, cp.radius * 0.25);
    presets.push({
      id: `cp-${cp.id.toLowerCase()}`,
      label: `据点 ${cp.name}`,
      position: [x + dirX * distance, ground + lift, z + dirZ * distance],
      target: [x, ground + 1, z],
      fov: 60,
    });
  }

  return presets;
}
