/**
 * 实体可视化（技术方案 §4.1）。
 * 玩家胶囊体 + 色块风格（BattleBit 风格）。
 */

import {
  type AnimationAction,
  type AnimationClip,
  AnimationMixer,
  Group,
  type Material,
  Mesh,
  type Object3D,
  CylinderGeometry,
  MeshBasicMaterial,
} from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS } from '../core/physics/collision';

const PLAYER_COLOR = 0x4477cc; // 蓝色玩家
const BOT_ENEMY_COLOR = 0xcc4444; // 红色敌方
const BOT_ALLY_COLOR = 0x44cc44; // 绿色友方

export interface CharacterModelAsset {
  scene: Object3D;
  animations: AnimationClip[];
}

interface AnimatedVisualState {
  mixer: AnimationMixer;
  root: Object3D;
  idle: AnimationAction;
  run?: AnimationAction;
  active: AnimationAction;
}

export function createPlayerVisual(): Group {
  return createCapsule(PLAYER_HEIGHT, PLAYER_RADIUS, PLAYER_COLOR);
}

export function createBotVisual(team: 'red' | 'blue', characterSource?: Object3D | CharacterModelAsset): Group {
  if (characterSource) return createCharacterVisual(characterSource);
  const color = team === 'red' ? BOT_ENEMY_COLOR : BOT_ALLY_COLOR;
  return createCapsule(PLAYER_HEIGHT, PLAYER_RADIUS, color);
}

/** 克隆共享的 CC0 GLB 角色；SkinnedMesh 通过 SkeletonUtils 保持独立骨骼状态。 */
function createCharacterVisual(source: Object3D | CharacterModelAsset): Group {
  const asset = isCharacterAsset(source) ? source : { scene: source, animations: [] };
  const group = new Group();
  const character = cloneSkinned(asset.scene);
  character.name = 'asset-character';
  character.rotation.y = Math.PI;
  character.traverse((object) => { object.userData.sharedAsset = true; });
  group.add(character);
  const idleClip = asset.animations.find((clip) => clip.name.includes('Idle_Gun')) ?? asset.animations[0];
  if (idleClip) {
    const mixer = new AnimationMixer(character);
    const idle = mixer.clipAction(idleClip);
    const runClip = asset.animations.find((clip) => clip.name.includes('|Run'));
    idle.play();
    group.userData.animation = {
      mixer,
      root: character,
      idle,
      run: runClip ? mixer.clipAction(runClip) : undefined,
      active: idle,
    } satisfies AnimatedVisualState;
    group.userData.mixer = mixer;
  }
  return group;
}

/** 推进 Bot 角色动画，在 idle 与 run 之间平滑切换。 */
export function updateBotVisual(visual: Group, dt: number, moving: boolean): void {
  const state = visual.userData.animation as AnimatedVisualState | undefined;
  if (!state) return;
  const next = moving && state.run ? state.run : state.idle;
  if (next !== state.active) {
    next.reset().play();
    state.active.crossFadeTo(next, 0.12, false);
    state.active = next;
  }
  state.mixer.update(dt);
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
    if (object.userData.sharedAsset) return;
    geometries.add(object.geometry as CylinderGeometry);
    const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of meshMaterials) materials.add(material);
  });
  const state = visual.userData.animation as AnimatedVisualState | undefined;
  state?.mixer.stopAllAction();
  if (state) state.mixer.uncacheRoot(state.root);
  visual.clear();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

function isCharacterAsset(source: Object3D | CharacterModelAsset): source is CharacterModelAsset {
  return 'scene' in source && 'animations' in source;
}
