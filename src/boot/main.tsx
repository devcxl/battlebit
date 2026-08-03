import { createRoot } from 'react-dom/client';
import { App } from '../ui/App';
import { type GameAPI, type HudSnapshot } from '../ui/GameEngineProvider';
import { GameCore } from '../core/engine/game';
import { Player } from '../core/entities/player';
import { Bot } from '../core/entities/bot';
import { Grenade } from '../core/entities/grenade';
import { ControlPoint, type UnitLike } from '../core/capture/control-point';
import { Match } from '../core/rules/match';
import { AIScheduler } from '../core/ai/scheduler';
import { NavMesh } from '../core/ai/navmesh';
import { WeaponController } from '../core/combat/weapons';
import { findNearestEntityHit, fireShot, createRng } from '../core/combat/hitscan';
import { capsuleAABB, PLAYER_HEIGHT, PLAYER_RADIUS } from '../core/physics/collision';
import { CombatFeedback } from '../core/combat/feedback';
import { SpatialHash } from '../core/physics/spatial-hash';
import { WORLD_LAYOUT } from '../config/world';
import { GameRenderer } from '../render/renderer';
import { WorldBuilder } from '../render/world-builder';
import { FPSCamera } from '../render/camera';
import { createPlayerVisual, createBotVisual, disposeEntityVisual, updateBotVisual } from '../render/entity-visual';
import { disposeVisualAssetLibrary, loadVisualAssetLibrary, type VisualAssetLibrary } from '../render/asset-library';
import { createFirstPersonWeapon, disposeFirstPersonWeapon, setFirstPersonWeaponAsset, setFirstPersonWeaponType, triggerMuzzleFlash, updateFirstPersonWeapon } from '../render/first-person-weapon';
import { DEFAULT_INPUT_SETTINGS, InputBridge, type InputSettings } from '../ui/input-bridge';
import { vec3, type Vec3 } from '../core/engine/math';
import { viewDirection } from '../core/engine/view-direction';

const BLUE_SPAWN = vec3(-180, 0.5, -180);
const GAME_TIME_LIMIT = 600; // 10 分钟最长对局

export function bootstrap(): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('缺少 #root 挂载节点');

  // ── 核心系统 ──
  const core = new GameCore();
  const player = new Player();
  player.pos = { ...BLUE_SPAWN };
  let weapon = new WeaponController('rifle');

  // 碰撞世界
  const hash = new SpatialHash();
  for (const box of WORLD_LAYOUT.boxes) {
    hash.addBox(box.id, box.aabb, box.destructible);
  }

  // NavMesh + 可达区
  const navmesh = new NavMesh();
  navmesh.build(WORLD_LAYOUT.boxes.map((b) => ({ aabb: b.aabb })));
  navmesh.floodFill(WORLD_LAYOUT.spawnPoints.map((s) => s.pos));

  // 对局系统
  const controlPoints = WORLD_LAYOUT.controlPoints.map(
    (pos, i) => new ControlPoint(`cp-${i + 1}`, pos),
  );
  const match = new Match();
  match.configure({
    killLimit: 100,
    respawnDelay: 3,
    spawnPoints: WORLD_LAYOUT.spawnPoints,
    controlPoints,
  });

  // Bot 系统
  const enemyCount = 24;
  const allyCount = 8;
  const bots: Bot[] = [];
  const scheduler = new AIScheduler();
  let matchTime = 0;

  function spawnBots(): void {
    bots.length = 0;
    // 敌方 24
    for (let i = 0; i < enemyCount; i++) {
      const sp = match.getSpawnPoint('red', () => i / 24);
      const bot = new Bot(`enemy-${i}`, "red", sp, navmesh, hash, createRng(1000 + i), controlPoints);
      bot.onDeath = (killerTeam) => match.onKill({ team: killerTeam } as UnitLike, bot, matchTime);
      bots.push(bot);
    }
    // 队友 8
    for (let i = 0; i < allyCount; i++) {
      const sp = match.getSpawnPoint('blue', () => i / 8);
      const bot = new Bot(`ally-${i}`, "blue", sp, navmesh, hash, createRng(2000 + i), controlPoints);
      bot.onDeath = (killerTeam) => match.onKill({ team: killerTeam } as UnitLike, bot, matchTime);
      bots.push(bot);
    }
  }

  // 手雷
  const grenades: Grenade[] = [];
  let grenadeCooldown = 0;

  // ── 渲染 ──
  const renderer = new GameRenderer();
  // 将 canvas 插入 #root 之前，确保 React UI 层覆盖在 canvas 上方
  document.body.insertBefore(renderer.domElement, rootEl);

  const worldBuilder = new WorldBuilder();
  worldBuilder.build();
  renderer.scene.add(worldBuilder.group);

  const camera = new FPSCamera();
  // 相机子节点（第一人称武器）需要随场景遍历才能参与渲染。
  renderer.scene.add(camera.camera);
  const weaponView = createFirstPersonWeapon();
  camera.camera.add(weaponView);
  let visualAssets: VisualAssetLibrary | null = null;

  function refreshWeaponVisual(): void {
    const weaponId = weapon.config.id as 'rifle' | 'smg' | 'pistol';
    setFirstPersonWeaponAsset(weaponView, visualAssets?.weapons[weaponId]);
  }

  const playerVisual = createPlayerVisual();
  // 第一人称相机位于玩家自身位置，不能渲染第三人称胶囊体。
  playerVisual.visible = false;
  renderer.scene.add(playerVisual);

  // Bot 可见物（资源未加载时回退为胶囊体）
  const botVisuals = new Map<string, ReturnType<typeof createBotVisual>>();

  function disposeBotVisuals(): void {
    for (const visual of botVisuals.values()) {
      renderer.scene.remove(visual);
      disposeEntityVisual(visual);
    }
    botVisuals.clear();
  }

  // ── HUD 状态 ──
  let hudListeners: (() => void)[] = [];
  let matchState: 'menu' | 'playing' | 'paused' | 'finished' = 'menu';
  let pointerLocked = false;
  let inputSettings = loadInputSettings();
  let winner: 'blue' | 'red' | null = null;
  let playerKills = 0;
  let playerDeaths = 0;
  let adsProgress = 0;
  const feedback = new CombatFeedback();
  let renderingDisposed = false;

  void loadVisualAssetLibrary().then((assets) => {
    if (renderingDisposed) {
      disposeVisualAssetLibrary(assets);
      return;
    }
    visualAssets = assets;
    refreshWeaponVisual();
    // 下一帧用已加载的角色模型重建 Bot 可见物。
    if (matchState === 'playing') disposeBotVisuals();
  });

  function notifyHud() { for (const fn of hudListeners) fn(); }

  // ── 战斗结算 ──
  /** 破坏一个可破坏掩体（碰撞哈希 + NavMesh + 渲染同步移除） */
  function destroyBox(boxId: string): void {
    const box = WORLD_LAYOUT.boxes.find((b) => b.id === boxId);
    if (!box || !box.destructible) return;
    hash.removeBox(box.id);
    // 从仍存在的碰撞盒重建，避免移除物与不可破坏物重叠时误开通网格。
    navmesh.build(
      WORLD_LAYOUT.boxes
        .filter((item) => hash.getBox(item.id))
        .map((item) => ({ aabb: item.aabb })),
    );
    navmesh.floodFill(WORLD_LAYOUT.spawnPoints.map((spawn) => spawn.pos));
    worldBuilder.destroyBox(box.id);
  }

  /** 破坏给定位置半径内的所有可破坏掩体 */
  function destroyBoxesInRadius(center: { x: number; z: number }, radius: number): void {
    for (const box of WORLD_LAYOUT.boxes) {
      if (!box.destructible) continue;
      const cx = (box.aabb.min.x + box.aabb.max.x) / 2;
      const cz = (box.aabb.min.z + box.aabb.max.z) / 2;
      if (Math.hypot(cx - center.x, cz - center.z) <= radius) {
        destroyBox(box.id);
      }
    }
  }

  function resolvePlayerShot(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }): void {
    if (weapon.magAmmo <= 0) { weapon.startReload(); return; }
    const shot = fireShot(hash, origin, dir, weapon.spread, 200, createRng(Math.floor(Math.random() * 1e9)));
    const liveEnemies = bots.filter((bot) => bot.alive && bot.team === 'red');
    const entityHit = findNearestEntityHit(
      origin,
      shot.direction,
      200,
      liveEnemies.map((bot) => ({ id: bot.id, aabb: capsuleAABB(bot.pos, PLAYER_RADIUS, PLAYER_HEIGHT) })),
      shot.hit ? shot.distance : Infinity,
    );
    const hitBot = entityHit ? liveEnemies.find((bot) => bot.id === entityHit.id) : undefined;
    if (hitBot) {
      hitBot.takeDamage(weapon.config.damage);
      feedback.recordHit(matchTime);
      notifyHud();
      if (!hitBot.alive) {
        playerKills++;
        match.onKill(player, hitBot, matchTime);
        feedback.recordKill(`敌军 ${hitBot.id}`, matchTime);
        notifyHud();
      }
    } else if (shot.hit && shot.boxId) {
      // 命中可破坏掩体 → 破坏
      const box = WORLD_LAYOUT.boxes.find((b) => b.id === shot.boxId);
      if (box?.destructible) {
        destroyBox(box.id);
      }
    }
  }

  // ── 战斗命令 ──
  function pauseMatch(): void {
    if (matchState !== 'playing') return;
    matchState = 'paused';
    core.stop();
    pausePlayerRespawn();
    input.detach();
    document.exitPointerLock?.();
    notifyHud();
  }

  function resumeMatch(): void {
    if (matchState !== 'paused') return;
    matchState = 'playing';
    input.attach();
    core.clock.reset();
    core.start();
    resumePlayerRespawn();
    notifyHud();
  }

  const commands = {
    setFireHeld: (held: boolean) => { fireHeld = held; },
    reload: () => weapon.startReload(),
    switchWeapon: (slot: number) => {
      const ids = ['rifle', 'smg', 'pistol'];
      if (ids[slot]) {
        weapon = weapon.switchWeapon(ids[slot]);
        setFirstPersonWeaponType(weaponView, weapon.config.id);
        refreshWeaponVisual();
      }
    },
    setAds: (ads: boolean) => { weapon.ads = ads; },
    throwGrenade: () => {
      if (grenadeCooldown <= 0) {
        const view = viewDirection(player.yaw);
        const dir = { x: view.x, y: 0.3, z: view.z };
        grenades.push(new Grenade(player.pos, dir));
        grenadeCooldown = 2;
      }
    },
    pause: pauseMatch,
    setPointerLocked: (locked: boolean) => { pointerLocked = locked; notifyHud(); },
  };
  let fireHeld = false;

  const input = new InputBridge(player, commands, renderer.domElement);
  input.setSettings(inputSettings);

  // ── 游戏 API ──
  const api: GameAPI = {
    startMatch: () => {
      matchState = 'playing';
      winner = null;
      playerKills = 0;
      playerDeaths = 0;
      feedback.reset();
      matchTime = 0;
      weapon = new WeaponController('rifle');
      adsProgress = 0;
      setFirstPersonWeaponType(weaponView, weapon.config.id);
      refreshWeaponVisual();
      player.respawn(BLUE_SPAWN);
      match.reset();
      spawnBots();
      grenades.length = 0;
      clearPlayerRespawn();
      disposeBotVisuals();
      input.attach();
      core.start();
      notifyHud();
    },
    getHudSnapshot: (): HudSnapshot => ({
      hp: player.hp,
      armor: player.armor,
      stamina: player.stamina,
      sprinting: player.sprinting,
      ...feedback.snapshot(matchTime),
      magAmmo: weapon.magAmmo,
      reserveAmmo: weapon.reserveAmmo,
      weaponName: weapon.config.name,
      ads: weapon.ads,
      pointerLocked,
      kills: playerKills,
      deaths: playerDeaths,
      matchState,
      winner,
      points: controlPoints.map((cp) => ({ id: cp.id, owner: cp.owner, progress: cp.progress })),
    }),
    pauseMatch,
    resumeMatch,
    getInputSettings: () => inputSettings,
    setInputSettings: (settings: InputSettings) => {
      inputSettings = sanitizeInputSettings(settings);
      input.setSettings(inputSettings);
      try {
        localStorage.setItem('battlebit.input-settings', JSON.stringify(inputSettings));
      } catch {
        // 存储不可用时继续使用本次会话内设置。
      }
      notifyHud();
    },
    subscribe: (fn: () => void) => {
      hudListeners.push(fn);
      return () => { hudListeners = hudListeners.filter((f) => f !== fn); };
    },
  };

  createRoot(rootEl).render(
      <App api={api} onMount={() => {}} onUnmount={() => {
        renderingDisposed = true;
        input.detach();
        core.stop();
        window.removeEventListener('resize', onResize);
        if (playerRespawnTimer) clearTimeout(playerRespawnTimer);
        disposeBotVisuals();
        renderer.scene.remove(playerVisual);
        disposeEntityVisual(playerVisual);
        camera.camera.remove(weaponView);
        renderer.scene.remove(camera.camera);
        disposeFirstPersonWeapon(weaponView);
        disposeVisualAssetLibrary(visualAssets);
        worldBuilder.dispose();
        renderer.dispose();
    }} />,
  );

  // 玩家死亡重生
  let playerRespawnTimer: ReturnType<typeof setTimeout> | undefined;
  let playerRespawnDeadline = 0;
  let pendingRespawnDelay: number | undefined;
  player.onDeath = () => {
    playerDeaths++;
    feedback.reset();
    match.onKill({ team: 'red' } as UnitLike, { team: 'blue' } as UnitLike, matchTime);
    notifyHud();
    schedulePlayerRespawn(3000);
  };

  function schedulePlayerRespawn(delay: number): void {
    clearPlayerRespawn();
    playerRespawnDeadline = performance.now() + delay;
    playerRespawnTimer = setTimeout(() => {
      playerRespawnTimer = undefined;
      if (matchState === 'paused') {
        pendingRespawnDelay = 0;
        return;
      }
      if (matchState !== 'playing') return;
      player.respawn(match.getSpawnPoint('blue', createRng(Date.now() | 0)));
      notifyHud();
    }, delay);
  }

  function pausePlayerRespawn(): void {
    if (!playerRespawnTimer) return;
    pendingRespawnDelay = Math.max(0, playerRespawnDeadline - performance.now());
    clearTimeout(playerRespawnTimer);
    playerRespawnTimer = undefined;
  }

  function resumePlayerRespawn(): void {
    if (pendingRespawnDelay === undefined) return;
    const delay = pendingRespawnDelay;
    pendingRespawnDelay = undefined;
    schedulePlayerRespawn(delay);
  }

  function clearPlayerRespawn(): void {
    if (playerRespawnTimer) clearTimeout(playerRespawnTimer);
    playerRespawnTimer = undefined;
    playerRespawnDeadline = 0;
    pendingRespawnDelay = undefined;
  }

  // ── 主循环 ──
  core.onTick = (dt) => {
    if (matchState !== 'playing') return;

    matchTime += dt;
    input.update();

    // 玩家移动
    player.moveSpeedMultiplier = weapon.moveMultiplier;
    player.step(dt, hash);
    const targetAdsProgress = weapon.ads ? 1 : 0;
    const adsStep = dt / (weapon.config.adsSpeed / 1000);
    adsProgress += Math.sign(targetAdsProgress - adsProgress) * Math.min(Math.abs(targetAdsProgress - adsProgress), adsStep);
    camera.setFov(80 - adsProgress * 20);
    camera.syncFromPlayer(player.pos, player.yaw, player.pitch);
    renderer.updateLightingFocus(player.pos);
    updateFirstPersonWeapon(
      weaponView,
      matchTime,
      player.input.forward !== 0 || player.input.strafe !== 0,
      adsProgress,
    );
    playerVisual.position.set(player.pos.x, player.pos.y, player.pos.z);

    // 玩家开火：weapon.update 返回是否射出一发（内部按 fireRate 门控）
    const shotFired = weapon.update(dt, fireHeld);
    if (shotFired) {
      const origin = { x: player.pos.x, y: player.pos.y + 1.5, z: player.pos.z };
      const dir = viewDirection(player.yaw, player.pitch);
      resolvePlayerShot(origin, dir);
      triggerMuzzleFlash(weaponView, matchTime);
    }

    // 手雷
    grenadeCooldown = Math.max(0, grenadeCooldown - dt);
    worldBuilder.updateEffects(dt);
    for (const g of [...grenades]) {
      g.step(dt, hash);
      if (g.exploded) {
        const playerDmg = g.explode(player.pos);
        if (playerDmg > 0) player.takeDamage(playerDmg);
        // 手雷对 Bot 的伤害
        for (const bot of bots) {
          if (!bot.alive) continue;
          const botDmg = g.explode(bot.pos);
          if (botDmg > 0) {
            bot.takeDamage(botDmg);
            if (!bot.alive) {
              match.onKill({ team: 'red' } as UnitLike, bot, matchTime);
            }
          }
        }
        // 手雷破坏范围内可破坏掩体
        destroyBoxesInRadius(g.pos, 6);
        grenades.splice(grenades.indexOf(g), 1);
      }
    }

    // Bot 决策 + 行动
    scheduler.tick(bots, dt, player.pos);

    // Bot 交战：敌方 Bot 对玩家开火（真实射线命中）
    for (const bot of bots) {
      if (!bot.alive || bot.team !== 'red' || bot.fsm.current !== 'combat') continue;
      if (bot.fireAtPlayer(dt, player.pos)) {
        // Bot 向玩家方向做 hitscan 射线检测
        const botEye: Vec3 = { x: bot.pos.x, y: bot.pos.y + 1.5, z: bot.pos.z };
        const dx = player.pos.x - bot.pos.x;
        const dz = player.pos.z - bot.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.1) continue;
        const aimDir: Vec3 = { x: dx / dist, y: 0, z: dz / dist };
        // Bot 散布（比玩家大，模拟 AI 精度）
        const botSpread = 0.04;
        const shot = fireShot(hash, botEye, aimDir, botSpread, 200, bot.rng);
        const playerHit = findNearestEntityHit(
          botEye,
          shot.direction,
          200,
          [{ id: 'player', aabb: capsuleAABB(player.pos, PLAYER_RADIUS, PLAYER_HEIGHT) }],
          shot.hit ? shot.distance : Infinity,
        );
        if (playerHit) {
          player.takeDamage(weapon.config.damage * 0.5);
        }
      }
    }

    // 据点 + 胜负
    const units: UnitLike[] = [player, ...bots];
    match.update(dt, matchTime, units);

    // 时间上限
    if (matchTime >= GAME_TIME_LIMIT) {
      matchState = 'finished';
      winner = match.blueScore > match.redScore ? 'blue' : 'red';
      notifyHud();
    }

    // 胜负判定
    if (match.state === 'finished' && matchState === 'playing') {
      matchState = 'finished';
      winner = match.winner;
      notifyHud();
    }

    // Bot 重生（由 match 重生队列驱动，简化：死亡 Bot 延迟 3s 复活）
    for (const bot of bots) {
      if (!bot.alive && bot.fsm.current === 'respawn') {
        const respawns = match.getReadyRespawns();
        if (respawns.some((r) => r.team === bot.team)) {
          bot.respawn(match.getSpawnPoint(bot.team, bot.rng));
        }
      }
    }

    // Bot 渲染同步
    for (const bot of bots) {
      let vis = botVisuals.get(bot.id);
      if (!vis && bot.alive) {
        vis = createBotVisual(bot.team, visualAssets?.characters[bot.team]);
        botVisuals.set(bot.id, vis);
        renderer.scene.add(vis);
      }
      if (vis) {
        vis.position.set(bot.pos.x, bot.pos.y, bot.pos.z);
        vis.rotation.y = bot.yaw;
        vis.visible = bot.alive;
        updateBotVisual(vis, dt, bot.path.length > bot.pathIndex);
      }
    }

    // 低频 HUD 刷新（每 100ms）
    if (Math.floor(matchTime * 10) % 5 === 0) notifyHud();
  };

  core.onRender = () => renderer.render(camera.camera);

  const onResize = () => { renderer.resize(); camera.resize(); };
  window.addEventListener('resize', onResize);
}

function loadInputSettings(): InputSettings {
  try {
    const value = localStorage.getItem('battlebit.input-settings');
    return value ? sanitizeInputSettings(JSON.parse(value)) : { ...DEFAULT_INPUT_SETTINGS };
  } catch {
    return { ...DEFAULT_INPUT_SETTINGS };
  }
}

function sanitizeInputSettings(value: Partial<InputSettings>): InputSettings {
  const sensitivity = Number(value.sensitivity);
  return {
    sensitivity: Number.isFinite(sensitivity) ? Math.min(0.006, Math.max(0.0005, sensitivity)) : DEFAULT_INPUT_SETTINGS.sensitivity,
    invertY: Boolean(value.invertY),
  };
}

bootstrap();
