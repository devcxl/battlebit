import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../ui/App';
import { GameCore } from '../core/engine/game';
import { Player } from '../core/entities/player';
import { SpatialHash } from '../core/physics/spatial-hash';
import { WORLD_LAYOUT } from '../config/world';
import { GameRenderer } from '../render/renderer';
import { WorldBuilder } from '../render/world-builder';
import { FPSCamera } from '../render/camera';
import { createPlayerVisual } from '../render/entity-visual';
import { InputBridge } from '../ui/input-bridge';
import { vec3 } from '../core/engine/math';

/** 装配入口：挂载 React UI + Three.js 渲染器 + GameCore 主循环 */
export function bootstrap(): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('缺少 #root 挂载节点');

  // React UI 壳
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  // ── GameCore ──
  const core = new GameCore();
  const player = new Player();
  player.pos = vec3(-180, 0.5, -180); // 蓝方出生点

  // ── 碰撞世界 ──
  const hash = new SpatialHash();
  for (const box of WORLD_LAYOUT.boxes) {
    hash.addBox(box.id, box.aabb, box.destructible);
  }

  // ── 输入 ──
  const input = new InputBridge(player);
  input.attach();

  // ── 渲染 ──
  const renderer = new GameRenderer();
  const canvasContainer = document.getElementById('game-canvas');
  if (canvasContainer instanceof HTMLElement) {
    renderer.mount(canvasContainer);
  } else {
    document.body.appendChild(renderer.domElement);
  }

  const worldBuilder = new WorldBuilder();
  worldBuilder.build();
  renderer.scene.add(worldBuilder.group);

  const camera = new FPSCamera();
  camera.enable(renderer.domElement);

  const playerVisual = createPlayerVisual();
  renderer.scene.add(playerVisual);

  // ── 主循环 ──
  core.onTick = (dt) => {
    input.update();
    player.step(dt, hash);
    // 同步渲染
    camera.syncPosition(
      player.pos.x,
      player.pos.y + 1.7, // 眼睛高度
      player.pos.z,
    );
    playerVisual.position.set(player.pos.x, player.pos.y, player.pos.z);
  };

  core.onRender = () => {
    renderer.render(camera);
  };

  // 窗口 resize
  window.addEventListener('resize', () => {
    renderer.resize();
    camera.resize();
  });

  core.start();
}

bootstrap();
