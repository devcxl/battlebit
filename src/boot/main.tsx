import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../ui/App';
import { type GameAPI, type HudSnapshot } from '../ui/GameEngineProvider';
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

export function bootstrap(): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('缺少 #root 挂载节点');

  const core = new GameCore();
  const player = new Player();
  player.pos = vec3(-180, 0.5, -180);

  const hash = new SpatialHash();
  for (const box of WORLD_LAYOUT.boxes) {
    hash.addBox(box.id, box.aabb, box.destructible);
  }

  const input = new InputBridge(player);
  const renderer = new GameRenderer();
  document.body.appendChild(renderer.domElement);

  const worldBuilder = new WorldBuilder();
  worldBuilder.build();
  renderer.scene.add(worldBuilder.group);

  const camera = new FPSCamera();
  camera.enable(renderer.domElement);

  const playerVisual = createPlayerVisual();
  renderer.scene.add(playerVisual);

  // ── HUD 状态 ──
  let hudListeners: (() => void)[] = [];
  let matchState: 'menu' | 'playing' | 'finished' = 'menu';
  let kills = 0;

  const api: GameAPI = {
    startMatch: () => {
      matchState = 'playing';
      kills = 0;
      player.respawn(vec3(-180, 0.5, -180));
      input.attach();
      core.start();
      notifyHud();
    },
    getHudSnapshot: (): HudSnapshot => ({
      hp: player.hp,
      armor: player.armor,
      magAmmo: 30,
      reserveAmmo: 120,
      weaponName: '步枪',
      ads: false,
      kills,
      matchState,
      winner: null,
    }),
    subscribe: (fn: () => void) => {
      hudListeners.push(fn);
      return () => { hudListeners = hudListeners.filter((f) => f !== fn); };
    },
  };

  function notifyHud() { for (const fn of hudListeners) fn(); }

  createRoot(rootEl).render(
    <StrictMode>
      <App api={api} onMount={() => {}} onUnmount={() => core.stop()} />
    </StrictMode>,
  );

  core.onTick = (dt) => {
    input.update();
    player.step(dt, hash);
    camera.syncPosition(player.pos.x, player.pos.y + 1.7, player.pos.z);
    playerVisual.position.set(player.pos.x, player.pos.y, player.pos.z);
  };

  core.onRender = () => renderer.render(camera);

  window.addEventListener('resize', () => { renderer.resize(); camera.resize(); });
}

bootstrap();
