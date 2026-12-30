import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

declare global {
  interface Window {
    __netDebug?: {
      getDebug: () => {
        status: string;
        playerId: number;
        combat: {
          hud: {
            ammo: number;
            reserve: number;
            weaponNumericId: number;
          };
        };
        loadout: {
          accepted: boolean;
          reason: string;
          classId: string;
          primary: string;
          secondary: string;
          attachments: string;
          applied: boolean;
          effectiveStats?: string;
        } | null;
        audio?: { lastTrigger: { key: string; slotId: string } | null } | null;
      };
      session: {
        getActiveWeaponConfig: () => {
          id: string;
          numericId: number;
          audioSlot: string;
          damage: number;
          fireRate: number;
          magazineSize: number;
          reserveAmmo: number;
          adsTime: number;
          reloadTime: number;
          switchTime: number;
          muzzleVelocity: number;
          spread: { hip: number; ads: number };
          recoil: { pitch: number; yaw: number };
          headshotMultiplier: number;
          soundSpread: number;
        };
        combat: {
          getState: () => {
            recoilPitch: number;
            recoilYaw: number;
          };
          onLocalFire: (
            origin: { x: number; y: number; z: number },
            dir: { x: number; y: number; z: number },
            weapon: unknown,
          ) => void;
        };
        sendLoadout: (loadout: {
          classId: string;
          primary: string;
          secondary: string;
          gadget: string;
          armor: string;
          attachments?: string;
        }) => boolean;
      };
    };
    __worldDebug?: {
      getWeaponId: () => string;
      getModelInfo: () => { weapon: { name: string; fallback: boolean } };
    };
  }
}

async function waitConnectedWithEffectiveStats(page: Page): Promise<void> {
  await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 15_000 });
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const d = window.__netDebug?.getDebug();
          if (!d?.loadout?.effectiveStats) return '';
          try {
            const payload = JSON.parse(d.loadout.effectiveStats) as {
              primary?: { id: string };
            };
            return payload.primary?.id ?? '';
          } catch {
            return '';
          }
        }),
      { timeout: 15_000, intervals: [150] },
    )
    .not.toBe('');
  await expect(page.getByTestId('loadout-effective-source-primary')).toHaveText('服务器确认');
}

/** Asserts the displayed primary effective stats equal the server LoadoutState. */
async function assertClientServerStatConsistency(page: Page, slot: 'primary' | 'secondary'): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate((slotName) => {
          const d = window.__netDebug?.getDebug();
          if (!d?.loadout?.effectiveStats) return ['no effectiveStats'];
          let stats: Record<string, unknown>;
          try {
            const payload = JSON.parse(d.loadout.effectiveStats) as Record<string, unknown>;
            stats = payload[slotName] as Record<string, unknown>;
          } catch {
            return ['invalid effectiveStats json'];
          }
          if (!stats) return ['missing role stats'];
          const issues: string[] = [];
          const source = document.querySelector(`[data-testid="loadout-effective-source-${slotName}"]`);
          if (source?.textContent?.trim() !== '服务器确认') issues.push('source not server');
          const root = document.querySelector(`[data-testid="loadout-effective-${slotName}"]`);
          if (root?.getAttribute('data-source') !== 'server') issues.push('root data-source not server');
          if (document.querySelector(`[data-testid="loadout-effective-mismatch-${slotName}"]`)) {
            issues.push('local/server preview mismatch');
          }
          const numericFields: Array<[string, number]> = [
            ['damage', stats.damage as number],
            ['fireRate', stats.fireRate as number],
            ['adsTime', stats.adsTime as number],
            ['reloadTime', stats.reloadTime as number],
            ['switchTime', stats.switchTime as number],
            ['magazineSize', stats.magazineSize as number],
            ['reserveAmmo', stats.reserveAmmo as number],
            ['muzzleVelocity', stats.muzzleVelocity as number],
            ['headshotMultiplier', stats.headshotMultiplier as number],
            ['armorDamageMultiplier', stats.armorDamageMultiplier as number],
            ['soundSpread', stats.soundSpread as number],
            ['recoilPitch', (stats.recoil as { pitch: number }).pitch],
            ['recoilYaw', (stats.recoil as { yaw: number }).yaw],
            ['spreadHip', (stats.spread as { hip: number }).hip],
            ['spreadAds', (stats.spread as { ads: number }).ads],
          ];
          for (const [key, expected] of numericFields) {
            const el = document.querySelector(`[data-testid="loadout-stat-${slotName}-${key}"]`);
            if (!el || el.getAttribute('data-source') !== 'server') {
              issues.push(`${key}: missing or not server-sourced`);
              continue;
            }
            const actual = Number(el.getAttribute('data-value'));
            if (!Number.isFinite(actual) || Math.abs(actual - expected) > 1e-9) {
              issues.push(`${key}: displayed=${el.getAttribute('data-value')} server=${expected}`);
            }
          }
          const audioEl = document.querySelector(`[data-testid="loadout-stat-${slotName}-audioSlot"]`);
          if (audioEl?.getAttribute('data-value') !== stats.audioSlot) {
            issues.push(`audioSlot: ${audioEl?.getAttribute('data-value')} != ${stats.audioSlot}`);
          }
          return issues;
        }, slot),
      { timeout: 15_000, intervals: [150] },
    )
    .toEqual([]);
}

async function assertModel(page: Page, weaponId: string): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const w = window;
          if (!w.__worldDebug) return null;
          return {
            id: w.__worldDebug.getWeaponId(),
            model: w.__worldDebug.getModelInfo().weapon.name,
            fallback: w.__worldDebug.getModelInfo().weapon.fallback,
          };
        }),
      { timeout: 20_000, intervals: [150] },
    )
    .toEqual({ id: weaponId, model: weaponId, fallback: false });
}

/** Checks recoil/spread/audio/model feedback matches the authoritative stats. */
async function assertCombatFeel(page: Page, expected: { weaponId: string; audioKey: string }): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const w = window;
          const d = w.__netDebug?.getDebug();
          const s = w.__netDebug?.session;
          if (!d?.loadout?.effectiveStats || !s) return ['not ready'];
          const payload = JSON.parse(d.loadout.effectiveStats) as {
            primary: {
              id: string;
              numericId: number;
              audioSlot: string;
              magazineSize: number;
              spread: { hip: number; ads: number };
              recoil: { pitch: number; yaw: number };
            };
          };
          const stats = payload.primary;
          const issues: string[] = [];
          const cfg = s.getActiveWeaponConfig();
          if (cfg.id !== stats.id) issues.push(`active id ${cfg.id} != ${stats.id}`);
          if (cfg.numericId !== stats.numericId) issues.push('active numericId mismatch');
          if (cfg.audioSlot !== stats.audioSlot) issues.push('active audioSlot mismatch');
          if (Math.abs(cfg.spread.hip - stats.spread.hip) > 1e-9) issues.push('active spread mismatch');
          if (Math.abs(cfg.recoil.pitch - stats.recoil.pitch) > 1e-9) issues.push('active recoil mismatch');
          if (cfg.magazineSize !== stats.magazineSize) issues.push('active magazine mismatch');
          // HUD crosshair uses server effective hip spread (ADS=false).
          const crosshair = document.querySelector('[data-testid="hud-crosshair"]');
          const gap = Number(crosshair?.getAttribute('data-gap'));
          const expectedGap = Math.round(11 + stats.spread.hip * 500);
          if (gap !== expectedGap) issues.push(`crosshair gap ${gap} != ${expectedGap}`);
          if (d.combat.hud.ammo !== stats.magazineSize) {
            issues.push(`hud ammo ${d.combat.hud.ammo} != ${stats.magazineSize}`);
          }
          if (d.combat.hud.weaponNumericId !== stats.numericId) {
            issues.push(`hud weapon ${d.combat.hud.weaponNumericId} != ${stats.numericId}`);
          }
          // Local fire feedback: recoil impulse and fire audio slot from effective config.
          const before = s.combat.getState().recoilPitch;
          s.combat.onLocalFire({ x: 0, y: 1.4, z: 0 }, { x: 0, y: 0, z: -1 }, cfg);
          const after = s.combat.getState().recoilPitch;
          if (Math.abs(after - before - stats.recoil.pitch) > 1e-6) {
            issues.push(`recoil delta ${after - before} != ${stats.recoil.pitch}`);
          }
          const last = s.getDebug().audio?.lastTrigger;
          return { issues, audioKey: last?.key, audioSlot: last?.slotId };
        }),
      { timeout: 15_000, intervals: [150] },
    )
    .toMatchObject({ issues: [], audioKey: expected.audioKey });
  await expect(page.getByTestId('hud-weapon-name')).toHaveText(
    expected.weaponId === 'm4a1' ? 'M4A1' : 'M200',
    { timeout: 10_000 },
  );
}

test.describe('T19 loadout UI and attachment closed loop', () => {
  test('browse 47 weapons/attachments → join → server-consistent stats/feel → switch weapon & attachments → rejection', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const username = `load_${suffix}`;
    const nickname = `Load_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);

      // Browser login through the real UI.
      await page.goto('/');
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      // Loadout modal: 47 official weapons + 25 attachments browsable, default unlocked.
      await page.getByTestId('lobby-loadout-open').click();
      await expect(page.getByTestId('loadout-panel')).toBeVisible();
      await expect(page.locator('[data-testid^="loadout-weapon-option-"]')).toHaveCount(47);
      for (const btn of await page.locator('[data-testid^="loadout-weapon-option-"]').all()) {
        await expect(btn).toHaveAttribute('data-unlocked', 'true');
      }
      const primaryCatalog = page.getByTestId('loadout-attachment-catalog-primary');
      await expect(primaryCatalog.locator('[data-attachment-id]')).toHaveCount(25);
      // Illegal attachment is blocked in UI with a reason.
      const blockedOptic = page.getByTestId('loadout-attachment-blocked-primary-sniper_scope');
      await expect(blockedOptic).toBeDisabled();
      await expect(blockedOptic).toHaveAttribute('data-reason', 'attachment_not_compatible');
      await expect(blockedOptic).toContainText('不兼容 M4A1');
      await blockedOptic.click({ force: true });
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('battlebit.loadout.v1') ?? '{}').attachments)).toBeUndefined();

      // Category filter (sniper = 7) and search; equip AK74 then back to M4A1.
      await page.getByTestId('loadout-weapon-category').selectOption('sniper');
      await expect(page.locator('[data-testid^="loadout-weapon-option-"]')).toHaveCount(7);
      await page.getByTestId('loadout-weapon-category').selectOption('all');
      await page.getByTestId('loadout-weapon-search').fill('ak74');
      await expect(page.locator('[data-testid^="loadout-weapon-option-"]')).toHaveCount(1);
      const baseDamage = Number(await page.getByTestId('loadout-stat-primary-damage').getAttribute('data-value'));
      await page.getByTestId('loadout-weapon-option-ak74').click();
      await expect(page.getByTestId('loadout-primary')).toHaveValue('ak74');
      const akDamage = Number(await page.getByTestId('loadout-stat-primary-damage').getAttribute('data-value'));
      expect(akDamage).not.toBe(baseDamage);
      await page.getByTestId('loadout-weapon-search').fill('m4a1');
      await page.getByTestId('loadout-weapon-option-m4a1').click();
      await expect(page.getByTestId('loadout-primary')).toHaveValue('m4a1');
      await page.getByTestId('loadout-weapon-search').fill('');

      // Equip attachments across slots (optic/muzzle/magazine/laser).
      const baseAds = Number(await page.getByTestId('loadout-stat-primary-adsTime').getAttribute('data-value'));
      const baseSpreadAds = Number(await page.getByTestId('loadout-stat-primary-spreadAds').getAttribute('data-value'));
      const baseMag = Number(await page.getByTestId('loadout-stat-primary-magazineSize').getAttribute('data-value'));
      const baseVelocity = Number(await page.getByTestId('loadout-stat-primary-muzzleVelocity').getAttribute('data-value'));
      await page.getByTestId('loadout-attachment-pick-primary-red_dot').click();
      await page.getByTestId('loadout-attachment-pick-primary-suppressor').click();
      await page.getByTestId('loadout-attachment-pick-primary-extended_mag').click();
      await page.getByTestId('loadout-attachment-pick-primary-laser_sight').click();
      await expect(page.getByTestId('loadout-effective-source-primary')).toHaveText('本地预览');
      expect(Number(await page.getByTestId('loadout-stat-primary-magazineSize').getAttribute('data-value'))).toBe(baseMag + 10);
      expect(Number(await page.getByTestId('loadout-stat-primary-spreadAds').getAttribute('data-value'))).toBeCloseTo(baseSpreadAds * 0.95, 9);
      expect(Number(await page.getByTestId('loadout-stat-primary-adsTime').getAttribute('data-value'))).toBeCloseTo(baseAds * 1.02, 9);
      expect(Number(await page.getByTestId('loadout-stat-primary-muzzleVelocity').getAttribute('data-value'))).toBeCloseTo(baseVelocity * 0.9, 9);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('battlebit.loadout.v1') ?? '{}').attachments)).toBe(
        'primary=extended_mag,primary=laser_sight,primary=red_dot,primary=suppressor',
      );

      await page.getByTestId('loadout-modal-close').click();
      await expect(page.getByTestId('loadout-modal')).toHaveCount(0);

      // Ensure world renderer is ready before connecting so session/model sync attaches.
      await expect
        .poll(async () => page.evaluate(() => Boolean(window.__worldDebug)), { timeout: 30_000 })
        .toBe(true);

      // Join the real server: server applies loadout + attachments immediately.
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
      // 局内从菜单打开配装（对局内左侧工作台隐藏）。
      await page.getByTestId('game-menu-button').click();
      await expect(page.getByTestId('game-menu')).toBeVisible();
      await expect(page.getByTestId('lobby-panel')).toHaveCount(0);
      await waitConnectedWithEffectiveStats(page);
      await assertClientServerStatConsistency(page, 'primary');
      const serverPrimary = await page.evaluate(() => {
        const d = window.__netDebug!.getDebug();
        const payload = JSON.parse(d.loadout!.effectiveStats!) as { primary: Record<string, unknown> };
        return payload.primary as {
          id: string;
          numericId: number;
          audioSlot: string;
          damage: number;
          magazineSize: number;
          reserveAmmo: number;
          spread: { hip: number; ads: number };
          recoil: { pitch: number; yaw: number };
        };
      });
      expect(serverPrimary.id).toBe('m4a1');
      expect(serverPrimary.magazineSize).toBe(baseMag + 10);
      expect(serverPrimary.reserveAmmo).toBe(140);
      // Client-confirmed loadout equals server state with server authoritative stats.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = window.__netDebug!.getDebug();
            return {
              accepted: d.loadout?.accepted,
              classId: d.loadout?.classId,
              primary: d.loadout?.primary,
              attachments: d.loadout?.attachments,
              effectiveStats: d.loadout?.effectiveStats,
            };
          }),
        )
        .toMatchObject({
          accepted: true,
          classId: 'assault',
          primary: 'm4a1',
          attachments: 'primary=extended_mag,primary=laser_sight,primary=red_dot,primary=suppressor',
        });
      await assertModel(page, 'm4a1');
      await assertCombatFeel(page, { weaponId: 'm4a1', audioKey: 'weapon_fire_ar' });

      // Runtime attachment swap: red_dot -> holo_sight becomes pending and server
      // recomputes effective stats; client displays server-confirmed values.
      await page.getByTestId('loadout-attachment-pick-primary-holo_sight').click();
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = window.__netDebug!.getDebug();
            if (!d.loadout || d.loadout.accepted !== true || d.loadout.applied !== false) return false;
            return (
              d.loadout.attachments ===
              'primary=extended_mag,primary=holo_sight,primary=laser_sight,primary=suppressor'
            );
          }),
        )
        .toBe(true);
      await expect(page.getByTestId('net-loadout')).toContainText('下次重生生效');
      await waitConnectedWithEffectiveStats(page);
      await assertClientServerStatConsistency(page, 'primary');
      expect(Number(await page.getByTestId('loadout-stat-primary-spreadAds').getAttribute('data-value'))).toBeCloseTo(
        baseSpreadAds * 0.92,
        9,
      );

      // Bypass the UI with an illegal attachment combination: server rejects it.
      await page.evaluate(() => {
        window.__netDebug!.session.sendLoadout({
          classId: 'assault',
          primary: 'm4a1',
          secondary: 'm9',
          gadget: 'sledge_hammer',
          armor: 'heavy',
          attachments: 'primary=sniper_scope',
        });
      });
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = window.__netDebug!.getDebug();
            return d.loadout ? `${d.loadout.accepted}:${d.loadout.reason}` : '';
          }),
        )
        .toBe('false:attachment_not_compatible');
      await expect(page.getByTestId('loadout-server-rejection')).toContainText('附件不兼容当前武器');
      await expect(page.getByTestId('loadout-rejection')).toContainText('附件不兼容当前武器');

      // Restore a legal pending loadout, then leave and join as Recon with M200.
      await page.getByTestId('loadout-attachment-pick-primary-red_dot').click();
      await expect
        .poll(async () => page.evaluate(() => window.__netDebug!.getDebug().loadout?.accepted === true))
        .toBe(true);
      await page.getByTestId('net-disconnect').click();
      await expect(page.getByTestId('net-connect')).toBeVisible();
      await page.getByTestId('lobby-loadout-open').click();

      await page.getByTestId('loadout-class-recon').click();
      await expect(page.getByTestId('loadout-primary')).toHaveValue('m200');
      // Sniper-incompatible extended_mag is blocked with a reason.
      await expect(page.getByTestId('loadout-attachment-blocked-primary-extended_mag')).toBeDisabled();
      await expect(page.getByTestId('loadout-attachment-blocked-primary-extended_mag')).toContainText('不兼容 M200');
      await page.getByTestId('loadout-attachment-pick-primary-sniper_scope').click();
      await page.getByTestId('loadout-attachment-pick-primary-suppressor').click();
      await page.getByTestId('loadout-attachment-pick-primary-bipod').click();
      await page.getByTestId('loadout-attachment-pick-primary-quick_mag').click();
      await page.getByTestId('loadout-attachment-pick-primary-laser_sight').click();
      const reconSaved = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('battlebit.loadout.v1') ?? '{}'),
      );
      expect(reconSaved.classId).toBe('recon');
      expect(reconSaved.primary).toBe('m200');
      expect(reconSaved.attachments).toBe(
        'primary=bipod,primary=laser_sight,primary=quick_mag,primary=sniper_scope,primary=suppressor',
      );

      await page.getByTestId('loadout-modal-close').click();
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('game-menu-button').click();
      await expect(page.getByTestId('game-menu')).toBeVisible();
      await waitConnectedWithEffectiveStats(page);
      await assertClientServerStatConsistency(page, 'primary');
      const reconServerPrimary = await page.evaluate(() => {
        const d = window.__netDebug!.getDebug();
        const payload = JSON.parse(d.loadout!.effectiveStats!) as { primary: Record<string, unknown> };
        return payload.primary as {
          id: string;
          audioSlot: string;
          damage: number;
          recoil: { pitch: number; yaw: number };
          spread: { hip: number; ads: number };
        };
      });
      expect(reconServerPrimary.id).toBe('m200');
      expect(reconServerPrimary.audioSlot).toBe('weapon_fire_sniper');
      expect(reconServerPrimary.damage).not.toBe(serverPrimary.damage);
      expect(reconServerPrimary.spread.hip).not.toBeCloseTo(serverPrimary.spread.hip, 4);
      expect(reconServerPrimary.recoil.pitch).not.toBeCloseTo(serverPrimary.recoil.pitch, 4);
      await assertModel(page, 'm200');
      await assertCombatFeel(page, { weaponId: 'm200', audioKey: 'weapon_fire_sniper' });
      await expect(page.getByTestId('loadout-class-label')).toContainText('侦察兵');
    } finally {
      await api.dispose();
    }
  });
});
