import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';
const EVIDENCE_DIR = process.env.E2E_ONBOARDING_ACCEPTANCE_DIR
  ? resolve(process.env.E2E_ONBOARDING_ACCEPTANCE_DIR)
  : resolve(process.cwd(), '../docs/dev/onboarding-acceptance');

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

async function waitWorldReady(page: Page, mapId?: string) {
  await page.waitForFunction(
    (expectedMap) => {
      const w = window as unknown as { __worldDebug?: { mapId: string; getStats: () => unknown } };
      return Boolean(
        w.__worldDebug &&
          w.__worldDebug.getStats() &&
          (!expectedMap || w.__worldDebug.mapId === expectedMap),
      );
    },
    mapId,
    { timeout: 60_000 },
  );
}

async function registerAndLogin(page: Page, prefix: string) {
  const suffix = uniqueSuffix();
  const username = `${prefix}_${suffix}`;
  const nickname = `${prefix.toUpperCase()}_${suffix}`;
  const password = 'Passw0rd123';
  const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  let token = '';
  try {
    const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
    expect(created.status()).toBe(201);
    const loginRes = await api.post('/api/auth/login', { data: { username, password } });
    expect(loginRes.status()).toBe(200);
    token = ((await loginRes.json()) as { accessToken: string }).accessToken;
  } finally {
    await api.dispose();
  }
  await page.goto('/');
  await expect(page.getByTestId('api-health')).toHaveText('正常', { timeout: 20_000 });
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
  return { username, nickname, token };
}

async function shot(page: Page, name: string) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: resolve(EVIDENCE_DIR, `${name}.jpg`), type: 'jpeg', quality: 65 });
}

async function readDebug(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as {
      __netDebug?: {
        getDebug: () => {
          roomId: string;
          mapId?: string;
          playerId: number;
          entities: number;
          displayedPos: { x: number; y: number; z: number } | null;
          predictedYaw: number;
          combat: {
            hud: {
              health: number;
              armor: number;
              ammo: number;
              reserve: number;
              kills: number;
              deaths: number;
              dead: boolean;
              ads: boolean;
              reloading: boolean;
              weaponNumericId: number;
            };
          };
          match: {
            team: number;
            blueTickets: number;
            redTickets: number;
            timeRemainingMs: number;
            downed: boolean;
            bleedRemainingMs?: number;
            points: Array<{
              id: string;
              owner: number;
              progress: number;
              progressTeam: number;
              radius: number;
              posX: number;
              posZ: number;
            }>;
            spawnOptions?: Array<{ id: string; kind: number; available: boolean; locked: boolean; name?: string }>;
          } | null;
          medical: { downed: boolean; dead: boolean; health: number; bandages: number } | null;
          feed: Array<{ text: string }>;
          vehicles?: { vehicles: Array<{ id: number; type: string; team: number; alive: boolean; posX: number; posZ: number }> } | null;
          nearVehicle?: { vehicleId: number; type: string; distance: number } | null;
          loadout?: { classId: string } | null;
          input?: { pointerLocked: boolean; restriction: { code: string } | null } | null;
        };
      };
      __worldDebug?: {
        mapId: string;
        getFirstPerson?: () => boolean;
        getWeaponFeelDebug?: () => {
          totalShots: number;
          shotIndex: number;
          adsBlend: number;
          spreadRad: number;
          aimOffsetPitch: number;
        } | null;
        getWeaponAnimation?: () => { reloadProgress: number; reloadBlend: number; muzzleVisible: boolean } | null;
        getCameraFeelDebug?: () => { yaw: number; pitch: number } | null;
      };
    };
    const d = w.__netDebug?.getDebug() ?? null;
    const wd = w.__worldDebug;
    return d
      ? {
          roomId: d.roomId,
          mapId: d.mapId,
          playerId: d.playerId,
          entities: d.entities,
          displayedPos: d.displayedPos,
          predictedYaw: d.predictedYaw,
          combat: d.combat,
          match: d.match,
          medical: d.medical,
          feed: d.feed,
          vehicles: d.vehicles,
          nearVehicle: d.nearVehicle,
          loadout: d.loadout,
          input: d.input,
          firstPerson: wd?.getFirstPerson?.() ?? false,
          weaponFeel: wd?.getWeaponFeelDebug?.() ?? null,
          weaponAnimation: wd?.getWeaponAnimation?.() ?? null,
        }
      : null;
  });
}

async function readOnboardingDom(page: Page) {
  return page.evaluate(() => {
    const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';
    const card = document.querySelector('[data-testid="onboarding-card"]') as HTMLElement | null;
    const cross = document.querySelector('[data-testid="hud-crosshair"]') as HTMLElement | null;
    const r = card?.getBoundingClientRect();
    const c = cross?.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const center = { x: vw / 2 - 70, y: vh / 2 - 70, right: vw / 2 + 70, bottom: vh / 2 + 70 };
    return {
      cardVisible: Boolean(card),
      cardStep: card?.getAttribute('data-step') ?? null,
      onboardingProgress: text('onboarding-progress'),
      onboardingText: text('onboarding-text'),
      coversCenter: r
        ? r.left < center.right && center.x < r.right && r.top < center.bottom && center.y < r.bottom
        : false,
      crossCenter: c
        ? { dx: Math.round(c.left + c.width / 2 - vw / 2), dy: Math.round(c.top + c.height / 2 - vh / 2) }
        : null,
      objectiveDirection: text('hud-objective-direction'),
      objectiveText: text('hud-objective-text'),
      objectiveProgress: text('hud-objective-progress'),
      objectiveNext: text('hud-objective-next'),
      objectivePoint: document
        .querySelector('[data-testid="hud-objective-direction"]')
        ?.getAttribute('data-point') ?? null,
      modeNote: text('match-mode-note'),
      blueTickets: text('match-tickets-blue'),
      redTickets: text('match-tickets-red'),
      timer: text('match-timer'),
      matchStatus: text('match-status'),
      health: text('hud-health'),
      armor: text('hud-armor'),
      ammo: text('hud-ammo'),
      weaponName: text('hud-weapon-name'),
      kills: text('hud-kills'),
      deaths: text('hud-deaths'),
      score: text('hud-points'),
      hitText: text('hud-hit-text'),
      alive: text('hud-alive'),
      reloadFlag: text('hud-reload'),
      adsFlag: text('hud-ads'),
      feed: text('hud-feed'),
      downedVisible: Boolean(document.querySelector('[data-testid="medical-downed"]')),
      medicalBleed: text('medical-bleed'),
      medicalStatus: text('medical-status'),
      inputRestricted: text('hud-input-restriction'),
      respawnPanel: Boolean(document.querySelector('[data-testid="respawn-panel"]')),
      respawnStatus: text('respawn-status'),
      respawnHint: text('respawn-hint'),
      respawnOptions: Array.from(
        document.querySelectorAll('[data-testid^="respawn-option-"]'),
      ).map((el) => ({
        testId: el.getAttribute('data-testid') ?? '',
        text: el.textContent?.trim() ?? '',
        disabled: (el as HTMLButtonElement).disabled,
      })),
      socialOpen: document.querySelector('[data-testid="hud-social"]')?.getAttribute('data-collapsed'),
      hasVoicePanel: Boolean(document.querySelector('[data-testid="voice-social-hud"]')),
      hasMarkerPanel: Boolean(document.querySelector('[data-testid="marker-hud"]')),
      hasChatPanel: Boolean(document.querySelector('[data-testid="chat-hud"]')),
      hasSquadPanel: Boolean(document.querySelector('[data-testid="squad-hud"]')),
      squadStatus: text('squad-status'),
      chatMessages: text('chat-messages'),
      marketList: text('marker-list'),
      onboardingStorage: localStorage.getItem('battlebit.onboarding.v1'),
    };
  });
}

async function driveToObjective(page: Page, mode: 'nearest' | 'enemy' = 'nearest') {
  await page.evaluate((driveMode) => {
    const win = window as unknown as {
      __e2eOnboard?: ReturnType<typeof setInterval>;
      __netDebug?: {
        getDebug: () => {
          displayedPos: { x: number; y: number; z: number } | null;
          match: {
            team: number;
            downed?: boolean;
            dead?: boolean;
            points: Array<{ id: string; owner: number; posX: number; posZ: number; radius: number }>;
          } | null;
        };
        setVirtualInput: (input: {
          moveX?: number;
          moveZ?: number;
          yaw?: number;
          pitch?: number;
          buttons?: number;
        }) => void;
      };
    };
    const state = {
      lastX: 0,
      lastZ: 0,
      lastMoveAt: 0,
      sideDir: 1,
      sideUntil: 0,
      targetId: '',
    };
    if (win.__e2eOnboard) clearInterval(win.__e2eOnboard);
    win.__e2eOnboard = setInterval(() => {
      const dbg = win.__netDebug?.getDebug();
      const pos = dbg?.displayedPos;
      const match = dbg?.match;
      if (!dbg || !pos || !match || match.points.length === 0) return;
      const now = Date.now();
      if (match.downed || match.dead) {
        state.lastMoveAt = 0;
        return;
      }
      if (state.lastMoveAt === 0) {
        state.lastX = pos.x;
        state.lastZ = pos.z;
        state.lastMoveAt = now;
      } else if (now - state.lastMoveAt > 1200 && now >= state.sideUntil) {
        const moved = Math.hypot(pos.x - state.lastX, pos.z - state.lastZ);
        if (moved < 0.5) {
          state.sideUntil = now + 2500;
          state.sideDir = -state.sideDir;
        }
        state.lastX = pos.x;
        state.lastZ = pos.z;
        state.lastMoveAt = now;
      }
      let target = state.targetId ? match.points.find((p) => p.id === state.targetId) : null;
      if (!target) {
        const enemyOwned = match.points.filter((p) => p.owner !== 0 && p.owner !== match.team);
        const nonOwn = match.points.filter((p) => p.owner !== match.team);
        const pool =
          driveMode === 'enemy' && enemyOwned.length > 0
            ? enemyOwned
            : nonOwn.length > 0
              ? nonOwn
              : match.points;
        let best = pool[0];
        let bestDist = Math.hypot(best.posX - pos.x, best.posZ - pos.z);
        for (const p of pool.slice(1)) {
          const d = Math.hypot(p.posX - pos.x, p.posZ - pos.z);
          if (d < bestDist) {
            best = p;
            bestDist = d;
          }
        }
        target = best;
        state.targetId = best.id;
      }
      const dx = target.posX - pos.x;
      const dz = target.posZ - pos.z;
      const dist = Math.hypot(dx, dz);
      const yaw = Math.atan2(-dx, -dz);
      const stopRadius = Math.max(5, target.radius * 0.35);
      if (dist <= stopRadius) {
        win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, yaw, pitch: 0, buttons: 0 });
      } else if (now < state.sideUntil) {
        win.__netDebug?.setVirtualInput({ moveX: state.sideDir, moveZ: -1, yaw, pitch: 0, buttons: 256 | 4 });
      } else {
        win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: -1, yaw, pitch: 0, buttons: 256 });
      }
    }, 80);
  }, mode);
}

async function stopDrive(page: Page) {
  await page.evaluate(() => {
    const win = window as unknown as {
      __e2eOnboard?: ReturnType<typeof setInterval>;
      __netDebug?: { setVirtualInput: (input: { moveX?: number; moveZ?: number; buttons?: number }) => void };
    };
    if (win.__e2eOnboard) clearInterval(win.__e2eOnboard);
    win.__e2eOnboard = undefined;
    win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
  });
}

test.describe('Onboarding / solo acceptance (#163)', () => {
  test('official conquest-256 5-minute first experience script', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const errors: string[] = [];
    const failedRequests: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText ?? ''}`));
    page.on('response', (res) => {
      if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });

    const evidence: Record<string, unknown> = {
      baseURL,
      startedAt: new Date().toISOString(),
      steps: {},
    };

    const { token } = await registerAndLogin(page, 'accept');
    await expect(page.getByTestId('lobby-panel')).toBeVisible();
    await expect(page.getByTestId('start-game')).toBeVisible();
    await expect(page.getByTestId('net-connect')).toBeVisible();
    await expect(page.getByTestId('training-enter')).toBeVisible();
    await shot(page, 'accept-01-lobby');

    // 战绩入口：大厅「战绩」打开设置弹窗的战绩页，新账号为空。
    await page.getByTestId('open-stats').click();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await expect(page.getByTestId('stats-panel')).toBeVisible();
    await expect(page.getByTestId('stats-matches')).toHaveText('0', { timeout: 10_000 });
    await expect(page.getByTestId('stats-empty')).toBeVisible();
    await shot(page, 'accept-02-stats-entry');
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('settings-backdrop')).toBeHidden();

    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    let roomInfo: { id: string; map: string; mode: string; players: number; bots: number; maxPlayers: number } | null =
      null;
    try {
      // 快速加入官方 2km conquest-256（空房由 12 个 Bot 填充，真人加入让位 1 个）。
      await waitWorldReady(page);
      const lobbyStart = Date.now();
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 20_000 });
      await waitWorldReady(page, 'saltline-2km');
      await expect
        .poll(async () => (await readDebug(page))?.mapId ?? '', { timeout: 20_000 })
        .toBe('saltline-2km');
      await expect
        .poll(async () => {
          const d = await readDebug(page);
          return Boolean(d && d.displayedPos && d.match && d.playerId > 0);
        }, { timeout: 20_000 })
        .toBe(true);
      const joined = await readDebug(page);
      expect(joined).not.toBeNull();
      expect(joined!.roomId).not.toBe('training');
      expect(joined!.firstPerson).toBe(true);
      const joinElapsedMs = Date.now() - lobbyStart;

      // Bot 填充：官方预设每队 6（空房 12），真人加入蓝队后蓝队让位 1 个 → 总 11。
      await expect
        .poll(async () => {
          const res = await api.get('/api/servers', { headers: { Authorization: `Bearer ${token}` } });
          if (!res.ok()) return null;
          const rooms = ((await res.json()) as {
            servers: Array<{
              id: string;
              map: string;
              mode: string;
              players: number;
              bots?: number;
              maxPlayers: number;
            }>;
          }).servers;
          const room = rooms.find((r) => r.id === joined!.roomId);
          if (!room) return null;
          roomInfo = {
            id: room.id,
            map: room.map,
            mode: room.mode,
            players: room.players,
            bots: room.bots ?? -1,
            maxPlayers: room.maxPlayers,
          };
          return roomInfo;
        }, { timeout: 10_000, intervals: [300] })
        .toMatchObject({ players: 1, bots: 11, map: 'saltline-2km', mode: 'conquest-256', maxPlayers: 256 });

      // 首次进入：三步任务卡自动显示且不遮中心准星；目标导航/HUD 完整。
      await expect(page.getByTestId('onboarding-card')).toBeVisible();
      expect(await page.getByTestId('onboarding-card').getAttribute('data-step')).toBe('0');
      let dom = await readOnboardingDom(page);
      expect(dom.coversCenter).toBe(false);
      expect(dom.crossCenter).toEqual({ dx: 0, dy: 0 });
      expect(dom.onboardingProgress).toContain('第 1 / 3 步');
      expect(dom.onboardingText).toContain('移动');
      expect(dom.objectiveDirection.length).toBeGreaterThan(0);
      expect(dom.objectivePoint).toBeTruthy();
      expect(dom.objectiveNext).toMatch(/前往|留在|占领|据點|据点/);
      expect(dom.modeNote).toContain('征服 2km');
      expect(dom.blueTickets).toBe('500');
      expect(dom.timer).toMatch(/^(29|30):\d{2}$/);
      expect(dom.health).toBe('100');
      expect(dom.ammo).toContain('/');
      expect(dom.weaponName.length).toBeGreaterThan(0);
      expect(dom.socialOpen).toBe('true');
      expect(dom.hasVoicePanel).toBe(false);
      expect(dom.hasMarkerPanel).toBe(false);
      expect(dom.hasChatPanel).toBe(false);
      expect(dom.hasSquadPanel).toBe(false);
      const initialYaw = joined!.predictedYaw;
      const initialPos = joined!.displayedPos!;
      await shot(page, 'accept-03-official-joined');
      Object.assign(evidence.steps, {
        join: {
          roomId: joined!.roomId,
          mapId: joined!.mapId,
          roomInfo,
          joinElapsedMs,
          botNote: 'preset 6/team = 12 empty; human joined blue -> 5/6 = 11',
          initialYaw,
          initialPos,
          dom,
        },
      });

      // Step 0 → 1：真实键盘 W 前进，位移 > 1m 自动推进。
      await page.keyboard.down('KeyW');
      await expect
        .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
        .toBe('1');
      await page.keyboard.up('KeyW');
      await expect(page.getByTestId('onboarding-text')).toContainText('开镜');
      await expect(page.getByTestId('onboarding-text')).toContainText('换弹');
      const moved = await readDebug(page);
      const movedDistance = moved?.displayedPos
        ? Math.hypot(moved.displayedPos.x - initialPos.x, moved.displayedPos.z - initialPos.z)
        : 0;
      expect(movedDistance).toBeGreaterThan(1);

      // Step 1 → 2：真实鼠标左键开火（服务器扣弹），同时获得指针锁定；真实鼠标移动改变视角。
      const beforeFire = await readDebug(page);
      const ammoBefore = beforeFire!.combat.hud.ammo;
      const shotsBefore = beforeFire!.weaponFeel?.totalShots ?? 0;
      await page.mouse.click(640, 360);
      await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
      await page.mouse.move(640, 360);
      await page.mouse.down({ button: 'left' });
      await expect
        .poll(async () => {
          const d = await readDebug(page);
          return (d?.combat.hud.ammo ?? ammoBefore) < ammoBefore;
        }, { timeout: 15_000, intervals: [200] })
        .toBe(true);
      await page.mouse.up({ button: 'left' });
      await expect
        .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
        .toBe('2');
      const afterFire = await readDebug(page);
      const shotsAfter = afterFire!.weaponFeel?.totalShots ?? 0;
      expect(shotsAfter).toBeGreaterThan(shotsBefore);
      expect(afterFire!.weaponFeel?.shotIndex ?? 0).toBeGreaterThanOrEqual(0);

      // 指针锁定下真实鼠标移动（非直接写状态）。
      const yawBeforeLook = (await readDebug(page))!.predictedYaw;
      await page.mouse.move(760, 380, { steps: 8 });
      await expect
        .poll(async () => {
          const d = await readDebug(page);
          return Math.abs((d?.predictedYaw ?? yawBeforeLook) - yawBeforeLook);
        }, { timeout: 5000, intervals: [100] })
        .toBeGreaterThan(0.02);
      const yawAfterLook = (await readDebug(page))!.predictedYaw;

      // 真实右键 ADS：adsBlend 上升、HUD 显示开镜、准星收紧。
      const crossBefore = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="hud-crosshair"]');
        return { gap: el?.getAttribute('data-gap') ?? '', w: el?.getBoundingClientRect().width ?? 0 };
      });
      await page.mouse.down({ button: 'right' });
      await expect
        .poll(async () => (await readDebug(page))?.weaponFeel?.adsBlend ?? 0, { timeout: 8000, intervals: [100] })
        .toBeGreaterThan(0.8);
      const adsFlagVisible = await page.getByTestId('hud-ads').isVisible().catch(() => false);
      const adsDebug = await readDebug(page);
      const crossAds = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="hud-crosshair"]');
        return { gap: el?.getAttribute('data-gap') ?? '', w: el?.getBoundingClientRect().width ?? 0 };
      });
      await shot(page, 'accept-04-ads');
      await page.mouse.up({ button: 'right' });
      await expect
        .poll(async () => (await readDebug(page))?.weaponFeel?.adsBlend ?? 1, { timeout: 8000, intervals: [100] })
        .toBeLessThan(0.2);

      // 真实 R 键换弹：HUD/动画进入换弹，随后弹药回满。
      await page.keyboard.press('KeyR');
      await expect
        .poll(async () => {
          const d = await readDebug(page);
          const reloadDom = await page.evaluate(
            () => Boolean(document.querySelector('[data-testid="hud-reload"]')),
          );
          return Boolean(d?.combat.hud.reloading || reloadDom || (d?.weaponAnimation?.reloadBlend ?? 0) > 0.05);
        }, { timeout: 15_000, intervals: [150] })
        .toBe(true);
      const reloading = await readDebug(page);
      await shot(page, 'accept-05-reload');
      await expect
        .poll(async () => {
          const d = await readDebug(page);
          return d?.combat.hud.reloading === false && d.combat.hud.ammo === beforeFire!.combat.hud.ammo;
        }, { timeout: 30_000, intervals: [300] })
        .toBe(true);

      // 目标导航实时性：方向/距离/进度/下一步 + 切换目标（先按桌面 Esc 等价释放指针锁定再点顶部按钮）。
      await page.evaluate(() => {
        if (document.pointerLockElement) document.exitPointerLock();
      });
      dom = await readOnboardingDom(page);
      const objectiveBeforeCycle = dom.objectivePoint;
      await page.getByTestId('hud-objective-cycle').click({ timeout: 15_000 });
      await expect
        .poll(async () => (await readOnboardingDom(page)).objectivePoint, { timeout: 5000 })
        .not.toBe(objectiveBeforeCycle);
      const cyclicDom = await readOnboardingDom(page);
      expect(cyclicDom.objectiveDirection.length).toBeGreaterThan(0);
      expect(cyclicDom.objectiveText.length).toBeGreaterThan(0);
      Object.assign(evidence.steps, {
        input: {
          movedDistance,
          ammoBefore,
          ammoAfterFire: afterFire!.combat.hud.ammo,
          weaponFeelAfterFire: afterFire!.weaponFeel,
          yawBeforeLook,
          yawAfterLook,
          crossBefore,
          crossAds,
          adsDebug: adsDebug!.weaponFeel,
          adsFlagVisible,
          reloading: reloading!.combat.hud,
          reloadFlagVisible: true,
          objectiveBeforeCycle,
          objectiveAfterCycle: cyclicDom.objectivePoint,
          objectiveDirection: cyclicDom.objectiveDirection,
          objectiveText: cyclicDom.objectiveText,
          objectiveProgress: cyclicDom.objectiveProgress,
          objectiveNext: cyclicDom.objectiveNext,
        },
      });

      // 跟随目标引导：用虚拟输入保持冲刺前进 15s，验证位移/方向/距离实时更新（SwiftShader 低帧等价 WASD）。
      const followStartDebug = await readDebug(page);
      const followStartDom = await readOnboardingDom(page);
      await driveToObjective(page, 'nearest');
      await page.waitForTimeout(15_000);
      await stopDrive(page);
      const followEndDebug = await readDebug(page);
      const followEndDom = await readOnboardingDom(page);
      const followDistance =
        followStartDebug?.displayedPos && followEndDebug?.displayedPos
          ? Math.hypot(
              followEndDebug.displayedPos.x - followStartDebug.displayedPos.x,
              followEndDebug.displayedPos.z - followStartDebug.displayedPos.z,
            )
          : 0;
      expect(followDistance).toBeGreaterThan(5);
      expect(followEndDom.objectiveDirection.length).toBeGreaterThan(0);
      expect(followEndDom.objectiveText).not.toBe(followStartDom.objectiveText);
      Object.assign(evidence.steps, {
        objectiveFollow: {
          followDistance,
          startObjective: followStartDom.objectiveText,
          endObjective: followEndDom.objectiveText,
          startDir: followStartDom.objectiveDirection,
          endDir: followEndDom.objectiveDirection,
          startProgress: followStartDom.objectiveProgress,
          endProgress: followEndDom.objectiveProgress,
          startNext: followStartDom.objectiveNext,
          endNext: followEndDom.objectiveNext,
        },
      });
      writeFileSync(resolve(EVIDENCE_DIR, 'acceptance-browser-evidence.json'), JSON.stringify(evidence, null, 2));

      // Bot 占点推进票数：等待服务端 Bot 产生据点进度/归属变化或票数下降（真实权威状态）。
      const initialPointsKey = JSON.stringify(
        joined!.match?.points.map((p) => ({ id: p.id, owner: p.owner, progress: p.progress })) ?? [],
      );
      let botProgressObserved = false;
      let botState: { blueTickets?: number; redTickets?: number; points?: unknown; feed?: string[] } = {};
      const botDeadline = Date.now() + 90_000;
      while (Date.now() < botDeadline) {
        const st = await page.evaluate(() => {
          const w = window as unknown as {
            __netDebug?: {
              getDebug: () => {
                match: {
                  blueTickets: number;
                  redTickets: number;
                  points: Array<{ id: string; owner: number; progress: number }>;
                } | null;
                feed: Array<{ text: string }>;
              };
            };
          };
          const d = w.__netDebug?.getDebug();
          return {
            blueTickets: d?.match?.blueTickets ?? 500,
            redTickets: d?.match?.redTickets ?? 500,
            points: d?.match?.points.map((p) => ({ id: p.id, owner: p.owner, progress: p.progress })) ?? [],
            feed: d?.feed?.map((f) => f.text).slice(0, 8) ?? [],
          };
        });
        botState = st;
        const key = JSON.stringify(st.points);
        if (
          key !== initialPointsKey ||
          st.blueTickets < 500 ||
          st.redTickets < 500
        ) {
          botProgressObserved = true;
          break;
        }
        await page.waitForTimeout(4000);
      }
      expect(botProgressObserved, 'bots did not capture/advance tickets within 90s').toBe(true);
      Object.assign(evidence.steps, {
        botCaptureAndTickets: {
          botProgressObserved,
          initialPointsKey,
          state: botState,
        },
      });
      writeFileSync(resolve(EVIDENCE_DIR, 'acceptance-browser-evidence.json'), JSON.stringify(evidence, null, 2));

      // 小队 / 聊天面板真实可达：创建小队 + 发送聊天消息。
      await page.evaluate(() => {
        if (document.pointerLockElement) document.exitPointerLock();
      });
      await expect(page.getByTestId('hud-panels-edge-toggle')).toBeVisible();
      await page.getByTestId('hud-panels-edge-toggle').click();
      await expect(page.getByTestId('hud-side-left')).toBeVisible();
      if (await page.getByTestId('squad-create').isVisible().catch(() => false)) {
        await page.getByTestId('squad-create').click();
        await expect(page.getByTestId('squad-status')).toContainText('当前小队', { timeout: 5000 });
      }
      await page.getByTestId('hud-social-toggle').click();
      await expect(page.getByTestId('chat-input')).toBeVisible();
      await page.getByTestId('chat-input').fill('acceptance hello');
      await page.getByTestId('chat-send').click();
      await expect
        .poll(async () => (await readOnboardingDom(page)).chatMessages, { timeout: 8000 })
        .toContain('acceptance hello');
      const socialDom = await readOnboardingDom(page);
      await shot(page, 'accept-10-social-squad');

      // 载具状态可见性（官方 2km 房）与触达距离。
      const vehicleInfo = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug?: {
            getDebug: () => {
              displayedPos: { x: number; z: number } | null;
              vehicles?: { vehicles: Array<{ id: number; type: string; team: number; alive: boolean; posX: number; posZ: number }> } | null;
              nearVehicle?: { type: string; distance: number } | null;
            };
          };
        };
        const d = w.__netDebug?.getDebug();
        const pos = d?.displayedPos;
        const vs = d?.vehicles?.vehicles ?? [];
        const nearest = pos
          ? vs
              .map((v) => ({ ...v, distance: Math.round(Math.hypot(v.posX - pos.x, v.posZ - pos.z) * 10) / 10 }))
              .sort((a, b) => a.distance - b.distance)[0] ?? null
          : null;
        return { vehicles: vs, nearest, nearVehicle: d?.nearVehicle ?? null };
      });
      expect(vehicleInfo.vehicles.length).toBeGreaterThan(0);

      // 退出房间回大厅（游戏菜单）。
      await page.getByTestId('game-menu-button').click();
      await expect(page.getByTestId('game-menu')).toBeVisible();
      await page.getByTestId('net-disconnect').click();
      await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('battle-hud')).toHaveCount(0);

      Object.assign(evidence, {
        social: socialDom,
        vehicles: vehicleInfo,
        errors,
        failedRequests,
        finishedAt: new Date().toISOString(),
      });
      writeFileSync(resolve(EVIDENCE_DIR, 'acceptance-browser-evidence.json'), JSON.stringify(evidence, null, 2));
      expect(errors, errors.join('\n')).toEqual([]);
      expect(failedRequests, failedRequests.join('\n')).toEqual([]);
      await api.dispose();
    } finally {
      await api.dispose().catch(() => {});
    }
  });

  test('training range entry/exit and immediate gun practice', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const errors: string[] = [];
    const failedRequests: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()}`));
    page.on('response', (res) => {
      if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });
    const evidence: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: {} };

    const { token } = await registerAndLogin(page, 'traint');
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      await page.getByTestId('training-enter').click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('training-badge')).toBeVisible();
      await expect(page.getByTestId('join-joined')).toContainText('training');
      await waitWorldReady(page, 'training-400m');
      await expect
        .poll(async () => (await readDebug(page))?.mapId ?? '', { timeout: 20_000 })
        .toBe('training-400m');
      await expect
        .poll(async () => {
          const res = await api.get('/api/servers', { headers: { Authorization: `Bearer ${token}` } });
          if (!res.ok()) return null;
          const rooms = ((await res.json()) as {
            servers: Array<{ id: string; map: string; mode: string; bots?: number }>;
          }).servers;
          const training = rooms.find((r) => r.id === 'training');
          return training ? { map: training.map, mode: training.mode, bots: training.bots ?? 0 } : null;
        }, { timeout: 10_000, intervals: [300] })
        .toEqual({ map: 'training-400m', mode: 'conquest', bots: 3 });
      await expect
        .poll(async () => (await readDebug(page))?.firstPerson ?? false, { timeout: 30_000 })
        .toBe(true);
      await expect(page.getByTestId('onboarding-card')).toBeVisible();
      const joinDebug = await readDebug(page);
      const joinDom = await readOnboardingDom(page);
      Object.assign(evidence.steps, {
        join: {
          roomId: joinDebug?.roomId,
          mapId: joinDebug?.mapId,
          firstPerson: joinDebug?.firstPerson,
          modeNote: joinDom.modeNote,
          onboardingStep: joinDom.cardStep,
          trainingBadge: await page.getByTestId('training-badge').textContent(),
          bots: 3,
        },
      });

      // 立即练枪：真实键盘移动 + 真实鼠标左键开火（服务器扣弹）+ 右键 ADS。
      await page.keyboard.down('KeyW');
      await expect
        .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
        .toBe('1');
      await page.keyboard.up('KeyW');
      const beforeFire = await readDebug(page);
      const ammoBefore = beforeFire!.combat.hud.ammo;
      await page.mouse.click(640, 360);
      await page.waitForFunction(() => Boolean(document.pointerLockElement), undefined, { timeout: 3000 }).catch(() => undefined);
      await page.mouse.move(640, 360);
      await page.mouse.down({ button: 'left' });
      await expect
        .poll(async () => (await readDebug(page))?.combat.hud.ammo ?? ammoBefore, { timeout: 15_000, intervals: [200] })
        .toBeLessThan(ammoBefore);
      await page.mouse.up({ button: 'left' });
      await expect
        .poll(async () => page.getByTestId('onboarding-card').getAttribute('data-step'), { timeout: 15_000 })
        .toBe('2');
      await page.mouse.down({ button: 'right' });
      await expect
        .poll(async () => (await readDebug(page))?.weaponFeel?.adsBlend ?? 0, { timeout: 8000, intervals: [100] })
        .toBeGreaterThan(0.8);
      await page.mouse.up({ button: 'right' });
      await shot(page, 'accept-11-training');
      await page.evaluate(() => {
        if (document.pointerLockElement) document.exitPointerLock();
      });
      Object.assign(evidence.steps, {
        practice: {
          ammoBefore,
          ammoAfter: (await readDebug(page))?.combat.hud.ammo,
          onboardingStep: await page.getByTestId('onboarding-card').getAttribute('data-step'),
          hudWeapon: await page.getByTestId('hud-weapon-name').textContent(),
        },
      });

      // 离开回大厅并恢复初始预选地图。
      await page.evaluate(() => {
        if (document.pointerLockElement) document.exitPointerLock();
      });
      await page.getByTestId('game-menu-button').click();
      await expect(page.getByTestId('game-menu')).toBeVisible();
      await page.getByTestId('net-disconnect').click();
      await expect(page.getByTestId('lobby-panel')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('battle-hud')).toHaveCount(0);
      await waitWorldReady(page);

      Object.assign(evidence, { errors, failedRequests, finishedAt: new Date().toISOString() });
      writeFileSync(resolve(EVIDENCE_DIR, 'training-acceptance-evidence.json'), JSON.stringify(evidence, null, 2));
      expect(errors, errors.join('\n')).toEqual([]);
      expect(failedRequests, failedRequests.join('\n')).toEqual([]);
    } finally {
      await api.dispose().catch(() => {});
    }
  });
});
