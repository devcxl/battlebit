import * as THREE from 'three';

/**
 * 世界与武器层共享的光照/大气/色调配置（前向氛围为主）。
 * 颜色为 sRGB 十六进制，创建 THREE.Color 时由 ColorManagement 转入线性工作空间。
 */
export const WORLD_LIGHTING = {
  sunColor: 0xfff0d6,
  sunIntensity: 2.6,
  sunOffset: [100, 160, 70] as [number, number, number],
  hemiSky: 0xd2e4f4,
  hemiGround: 0x4c4433,
  hemiIntensity: 1.25,
  fogColor: 0xbfd0dc,
  skyZenith: 0x4b7fbd,
  skyHorizon: 0xd3e0ea,
  skyGround: 0x93a2aa,
  sunDisc: 0xfff6e2,
  cloudColor: 0xf2f6fb,
  toneMappingExposure: 1.0,
  shadow: {
    mapSize: 2048,
    extent: 60,
    near: 10,
    far: 420,
    bias: -0.0005,
    normalBias: 0.02,
  },
} as const;

export interface WorldLightRig {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
}

/** 创建主世界光照（一盏方向主光 + 半球环境光）。阴影开关由画质档位后置控制。 */
export function createWorldLightRig(): WorldLightRig {
  const hemi = new THREE.HemisphereLight(
    WORLD_LIGHTING.hemiSky,
    WORLD_LIGHTING.hemiGround,
    WORLD_LIGHTING.hemiIntensity,
  );
  hemi.name = 'world:hemi';
  const sun = new THREE.DirectionalLight(WORLD_LIGHTING.sunColor, WORLD_LIGHTING.sunIntensity);
  sun.name = 'world:sun';
  const [sx, sy, sz] = WORLD_LIGHTING.sunOffset;
  sun.position.set(sx, sy, sz);
  sun.castShadow = true;
  sun.shadow.mapSize.set(WORLD_LIGHTING.shadow.mapSize, WORLD_LIGHTING.shadow.mapSize);
  const extent = WORLD_LIGHTING.shadow.extent;
  sun.shadow.camera.left = -extent;
  sun.shadow.camera.right = extent;
  sun.shadow.camera.top = extent;
  sun.shadow.camera.bottom = -extent;
  sun.shadow.camera.near = WORLD_LIGHTING.shadow.near;
  sun.shadow.camera.far = WORLD_LIGHTING.shadow.far;
  sun.shadow.bias = WORLD_LIGHTING.shadow.bias;
  sun.shadow.normalBias = WORLD_LIGHTING.shadow.normalBias;
  return { hemi, sun };
}
