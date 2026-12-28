import type { RenderPackage } from './world-package';
import type { CameraPreset } from './stats';

/**
 * 由渲染包生成关键机位预设（供调试 UI 与视觉检查清单使用）。
 * 旧 400m 图的关键机位：全图鸟瞰、出生区、据点 A/B/C、建筑/平台等。
 */
export function buildCameraPresets(pkg: RenderPackage): CameraPreset[] {
  const presets: CameraPreset[] = [
    {
      id: 'overview',
      label: '全图鸟瞰',
      position: [0, 190, 320],
      target: [0, 0, 0],
      fov: 55,
    },
    {
      id: 'overview-top',
      label: '高空俯视',
      position: [0, 380, 40],
      target: [0, 0, 0],
      fov: 55,
    },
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
  ];

  for (const zone of pkg.spawnZones) {
    const point = zone.points[0] ?? zone.min;
    const teamLabel = zone.team === 'blue' ? '蓝方出生区' : '红方出生区';
    presets.push({
      id: `${zone.id}`,
      label: teamLabel,
      position: [point[0], 12, point[2]],
      target: [0, 2, 0],
      fov: 60,
    });
  }

  for (const cp of pkg.controlPoints) {
    const [x, , z] = cp.position;
    const distanceToCenter = Math.hypot(x, z);
    if (distanceToCenter < 1) continue;
    // 据点 B 周围有 4 根柱子（z 70-85），使用从南向北俯瞰的专属机位。
    if (cp.id === 'B') {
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
    presets.push({
      id: `cp-${cp.id.toLowerCase()}`,
      label: `据点 ${cp.name}`,
      position: [x + dirX * distance, 13, z + dirZ * distance],
      target: [x, 1, z],
      fov: 60,
    });
  }

  return presets;
}
