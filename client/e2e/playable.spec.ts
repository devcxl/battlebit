import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MatchStatus,
  MessageType,
  PROTOCOL_VERSION,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodeMatchState,
  encodeHandshake,
  encodeInput,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
  type MatchState,
} from '../src/protocol';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

let accountSeq = 0;

async function createAccount(
  api: Awaited<ReturnType<typeof playwrightRequest.newContext>>,
  prefix: string,
): Promise<{ username: string; accessToken: string }> {
  accountSeq += 1;
  const tag = `${prefix}${accountSeq}${uniqueSuffix()}`;
  const username = tag.toLowerCase();
  const password = 'Passw0rd123';
  const created = await api.post('/api/auth/register', {
    data: { username, password, nickname: tag },
  });
  expect(created.status()).toBe(201);
  const login = await api.post('/api/auth/login', { data: { username, password } });
  expect(login.status()).toBe(200);
  const body = (await login.json()) as { accessToken: string };
  return { username, accessToken: body.accessToken };
}

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out.buffer;
}

function bytesOf(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

interface RoomRow {
  id: string;
  map: string;
  mode: string;
  players: number;
  maxPlayers: number;
  status: string;
  queue: number;
}

/** Raw Node WebSocket headless client speaking the shared wire protocol. */
class HeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; text: string; actorId: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly roomId = '',
  ) {}

  connect(): Promise<HandshakeAck> {
    return new Promise<HandshakeAck>((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => reject(new Error('headless handshake timeout')), 8000);
      ws.onopen = () => {
        ws.send(
          copyBytes(
            encodeHandshake({
              version: PROTOCOL_VERSION,
              accessToken: this.token,
              clientVersion: 'e2e-playable',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
            }),
          ),
        );
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('headless websocket error'));
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (!this.ack) reject(new Error(this.error ?? 'headless socket closed'));
      };
      ws.onmessage = (event: MessageEvent) => {
        const data = bytesOf(event.data);
        if (!data) return;
        if (data.length === 0) {
          if (ws.readyState === 1) ws.send(new ArrayBuffer(0));
          return;
        }
        try {
          this.handleFrame(data);
          if (!this.ack && (messageTypeOf(data) as MessageType) === MessageType.HandshakeAck) {
            const ack = decodeHandshakeAck(data);
            this.ack = ack;
            clearTimeout(timer);
            if (!ack.accepted) {
              this.error = ack.message;
              reject(new Error(`handshake rejected: ${ack.errorCode} ${ack.message}`));
              return;
            }
            resolve(ack);
          }
        } catch (err) {
          this.error = err instanceof Error ? err.message : String(err);
        }
      };
    });
  }

  private handleFrame(data: Uint8Array): void {
    switch (data[0]) {
      case MessageType.AuthorityState: {
        this.authority = decodeAuthorityState(data);
        this.playerId = this.authority.playerId;
        break;
      }
      case MessageType.MatchState: {
        this.match = decodeMatchState(data);
        break;
      }
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({ kind: ev.kind, text: ev.text, actorId: ev.actorId });
        break;
      }
      case MessageType.Error: {
        this.error = 'server error frame';
        break;
      }
      default:
        break;
    }
  }

  startAutoPlay(): void {
    if (this.inputTimer) return;
    this.inputTimer = setInterval(() => this.step(), 50);
  }

  private step(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    const pos = this.authority?.pos ?? { x: 0, y: 0, z: 0 };
    const blue = this.playerId % 2 === 1;
    const target = blue ? { x: -80, z: -50 } : { x: 80, z: 60 };
    const dx = target.x - pos.x;
    const dz = target.z - pos.z;
    const distance = Math.hypot(dx, dz);
    let yaw = this.authority?.yaw ?? 0;
    let moveZ = 0;
    let buttons = 0;
    if (distance > 8) {
      yaw = Math.atan2(-dx, -dz);
      moveZ = -1;
      buttons |= Button.Sprint;
    }
    if (distance <= 16 && this.seq % 4 === 0) buttons |= Button.ADS;
    if (this.seq % 8 === 0) buttons |= Button.Fire;
    if (this.seq % 40 === 20) buttons |= Button.Reload;
    this.seq += 1;
    ws.send(
      copyBytes(
        encodeInput({
          seq: this.seq,
          clientTick: this.seq * 3,
          moveX: 0,
          moveZ,
          yaw,
          pitch: 0,
          buttons,
        }),
      ),
    );
  }

  close(): void {
    if (this.inputTimer) {
      clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // Ignore cleanup errors.
    }
    this.ws = null;
  }
}

async function fetchServers(api: Awaited<ReturnType<typeof playwrightRequest.newContext>>, token: string): Promise<RoomRow[]> {
  const res = await api.get('/api/servers', { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  return (await res.json()).servers as RoomRow[];
}

async function startBrowserAutoPlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as {
      __e2eAuto?: ReturnType<typeof setInterval>;
      __netDebug?: {
        getDebug: () => {
          playerId: number;
          displayedPos: { x: number; y: number; z: number } | null;
          match: { team: number } | null;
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
    if (win.__e2eAuto) clearInterval(win.__e2eAuto);
    win.__e2eAuto = setInterval(() => {
      const dbg = win.__netDebug?.getDebug();
      const pos = dbg?.displayedPos;
      if (!dbg || !pos) return;
      const team = dbg.match?.team ?? (dbg.playerId % 2 === 1 ? 1 : 2);
      const target = team === 1 ? { x: -80, z: -50 } : { x: 80, z: 60 };
      const dx = target.x - pos.x;
      const dz = target.z - pos.z;
      const distance = Math.hypot(dx, dz);
      const tick = Math.floor(performance.now() / 100);
      const fire = tick % 2 === 0 ? 1 : 0;
      if (distance > 8) {
        win.__netDebug?.setVirtualInput({
          moveX: 0,
          moveZ: -1,
          yaw: Math.atan2(-dx, -dz),
          pitch: 0,
          buttons: (1 << 8) | fire,
        });
      } else {
        win.__netDebug?.setVirtualInput({
          moveX: 0,
          moveZ: 0,
          buttons: fire,
        });
      }
    }, 80);
  });
}

async function stopBrowserAutoPlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as {
      __e2eAuto?: ReturnType<typeof setInterval>;
      __netDebug?: { setVirtualInput: (input: { moveX?: number; moveZ?: number; buttons?: number }) => void };
    };
    if (win.__e2eAuto) clearInterval(win.__e2eAuto);
    win.__e2eAuto = undefined;
    win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
  });
}

test.describe('T15 playable loop on legacy 400m debug room', () => {
  test('login → servers → join → move/shoot → capture → markers → 32 capacity → settlement', async ({ page }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const username = `play_${suffix}`;
    const nickname = `Play_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: HeadlessClient[] = [];
    const extras: HeadlessClient[] = [];
    const previousTLSReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const loginBody = (await login.json()) as { accessToken: string; user: { id: string } };
      const accessToken = loginBody.accessToken;
      const userId = loginBody.user.id;

      // Browser login through the real UI.
      await page.goto('/');
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      // Server list: debug room is legacy 400m with <=32 capacity, never mixed
      // into the 128v128 official saltline pool.
      await expect(page.getByTestId('servers-panel')).toBeVisible();
      let servers: RoomRow[] = [];
      await expect
        .poll(async () => {
          servers = await fetchServers(api, accessToken);
          return servers.length;
        }, { timeout: 10_000 })
        .toBeGreaterThan(0);
      for (const s of servers) {
        expect(s.map).toBe('training-400m');
        expect(s.maxPlayers).toBeLessThanOrEqual(32);
      }
      const room = servers[0];
      expect(room.map).toBe('training-400m');
      expect(room.mode).toBe('conquest');
      expect(room.maxPlayers).toBe(32);
      await expect(page.getByTestId(`server-${room.id}-count`)).toContainText('/ 32');

      // Join via server list enters gameplay directly, then leave back to lobby.
      await page.getByTestId(`join-${room.id}`).click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('join-joined')).toContainText(room.id);
      await page.getByTestId('game-menu-button').click();
      await page.getByTestId('net-disconnect').click();
      await expect(page.getByTestId('lobby-panel')).toBeVisible();
      await expect(page.getByTestId('join-status')).toHaveCount(0);
      await expect
        .poll(async () => {
          const list = await fetchServers(api, accessToken);
          return list.find((s) => s.id === room.id)?.players ?? -1;
        }, { timeout: 10_000 })
        .toBe(0);

      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect(page.getByTestId('battle-hud')).toBeVisible();
      await expect(page.getByTestId('net-tick')).not.toContainText('tick 0');
      await expect
        .poll(async () => page.evaluate(() => (window as unknown as { __netDebug?: { getDebug: () => { match: unknown; entities: number } } }).__netDebug?.getDebug().match != null))
        .toBe(true);

      // 8 headless clients + 1 browser = 9 clients (8-16 mixed match).
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const roomId = room.id;
      await Promise.all(
        Array.from({ length: 8 }, async (_, idx) => {
          const acct = await createAccount(api, `hp${idx}`);
          const c = new HeadlessClient(wsURL, acct.accessToken, roomId);
          await c.connect();
          headless.push(c);
        }),
      );
      for (const c of headless) c.startAutoPlay();
      await expect
        .poll(async () => {
          const list = await fetchServers(api, accessToken);
          return list.find((s) => s.id === roomId)?.players ?? 0;
        }, { timeout: 10_000 })
        .toBe(9);

      await startBrowserAutoPlay(page);

      // Movement: local predicted/displayed position changes.
      const initialPos = await page.evaluate(() => {
        const dbg = (window as unknown as {
          __netDebug: { getDebug: () => { displayedPos: { x: number; z: number } | null } };
        }).__netDebug.getDebug();
        return dbg.displayedPos ? { x: dbg.displayedPos.x, z: dbg.displayedPos.z } : null;
      });
      expect(initialPos).not.toBeNull();
      await expect
        .poll(async () => {
          const dbg = await page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug: { getDebug: () => { displayedPos: { x: number; z: number } | null } };
            }).__netDebug.getDebug();
            return d.displayedPos ? { x: d.displayedPos.x, z: d.displayedPos.z } : null;
          });
          if (!dbg || !initialPos) return 0;
          return Math.hypot(dbg.x - initialPos.x, dbg.z - initialPos.z);
        }, { timeout: 15_000 })
        .toBeGreaterThan(5);

      // Shooting: authoritative ammo decreases after fire inputs/ShotFired.
      const initialAmmo = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { combat: { hud: { ammo: number } } } };
        }).__netDebug.getDebug();
        return d.combat.hud.ammo;
      });
      await expect
        .poll(async () => {
          const ammo = await page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug: { getDebug: () => { combat: { hud: { ammo: number } } } };
            }).__netDebug.getDebug();
            return d.combat.hud.ammo;
          });
          // Client never predicts ammo locally: only server ShotFired/Restore events
          // can reduce it below the initial magazine.
          return ammo < initialAmmo;
        }, { timeout: 15_000, intervals: [200] })
        .toBe(true);

      // Capture: clients converge on B/C; wait for a control point to flip
      // owner and for the HUD feed/capture announcement to reflect it.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug: { getDebug: () => { match: { points: Array<{ owner: number; progress: number }> } | null } };
            }).__netDebug.getDebug();
            return d.match?.points.some((p) => p.owner !== 0 || p.progress > 0.25) ?? false;
          }),
          { timeout: 65_000, intervals: [300] },
        )
        .toBe(true);
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const text = document.querySelector('[data-testid="hud-feed"]')?.textContent ?? '';
            return text.includes('占领') || text.includes('据点');
          }),
          { timeout: 20_000 },
        )
        .toBe(true);

      // Stop firing so 10Hz HUD values are directly comparable with the latest
      // throttled session snapshot/MatchState mapping.
      await stopBrowserAutoPlay(page);
      await page.waitForTimeout(300);
      await expect
        .poll(async () => page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { getDebug: () => {
            combat: { hud: { health: number; armor: number; ammo: number; reserve: number; kills: number; deaths: number; dead: boolean } };
            match: MatchState | null;
            feed: Array<{ text: string }>;
          } };
        };
        const d = w.__netDebug.getDebug();
        const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';
        const issues: string[] = [];
        const hud = d.combat.hud;
        if (text('hud-health') !== String(hud.health)) issues.push(`health ${text('hud-health')} != ${hud.health}`);
        if (text('hud-armor') !== String(hud.armor)) issues.push(`armor ${text('hud-armor')} != ${hud.armor}`);
        if (text('hud-ammo') !== `${hud.ammo} / ${hud.reserve}`) issues.push(`ammo ${text('hud-ammo')} != ${hud.ammo} / ${hud.reserve}`);
        if (text('hud-kills') !== String(hud.kills)) issues.push(`kills mismatch`);
        if (text('hud-deaths') !== String(hud.deaths)) issues.push(`deaths mismatch`);
        if (text('hud-alive') !== (hud.dead ? '已阵亡' : '存活')) issues.push(`alive mismatch`);
        const m = d.match;
        if (m) {
          // The DOM reflects the 10Hz throttled published state, while getDebug()
          // reads the latest snapshot/MatchState; allow one throttle window.
          const blueDom = Number(text('match-tickets-blue'));
          if (!Number.isFinite(blueDom) || Math.abs(blueDom - m.blueTickets) > 0.8) {
            issues.push(`blue tickets ${text('match-tickets-blue')} != ${m.blueTickets}`);
          }
          const redDom = Number(text('match-tickets-red'));
          if (!Number.isFinite(redDom) || Math.abs(redDom - m.redTickets) > 0.8) {
            issues.push(`red tickets ${text('match-tickets-red')} != ${m.redTickets}`);
          }
          const clock = text('match-timer');
          const parts = clock.split(':').map(Number);
          const domSec = parts[0] * 60 + parts[1];
          const snapSec = Math.ceil(m.timeRemainingMs / 1000);
          if (!Number.isFinite(domSec) || Math.abs(domSec - snapSec) > 1.2) issues.push(`timer ${clock} vs ${snapSec}s`);
          for (const p of m.points) {
            const row = text(`hud-point-${p.id}`);
            const owner = p.owner === 1 ? '蓝方' : p.owner === 2 ? '红方' : '中立';
            if (!row.includes(owner)) issues.push(`point ${p.id} owner ${row}`);
            if (p.spawnLocked && !row.includes('重生锁定')) issues.push(`point ${p.id} spawn lock`);
            const pctDom = Number(text(`hud-point-${p.id}-progress`).replace('%', ''));
            if (!Number.isFinite(pctDom) || Math.abs(pctDom - p.progress * 100) > 6) {
              issues.push(`point ${p.id} progress ${text(`hud-point-${p.id}-progress`)} != ${(p.progress * 100).toFixed(0)}%`);
            }
          }
        }
        return issues;
      }), { timeout: 20_000, intervals: [200] })
        .toEqual([]);

      // Three.js world markers: control-point markers + nameplates from the
      // interpolated/AOI entity set, excluding local player, synced to snapshot.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __worldDebug?: { getMarkerDebug: () => { active: number; nameplates: number; controlPoints: number } };
            };
            const m = w.__worldDebug?.getMarkerDebug();
            return Boolean(m && m.controlPoints === 3 && m.nameplates > 0);
          }),
          { timeout: 20_000 },
        )
        .toBe(true);
      const markerCheck = await page.evaluate(() => {
        const w = window as unknown as {
          __worldDebug: { getMarkerDebug: () => { entries: Array<{ key: string; kind: string; pos: { x: number; z: number } }>; active: number; created: number } };
          __netDebug: {
            getDebug: () => { playerId: number };
            session: { getLatestSnapshot: () => { entities: Array<{ id: number; pos: { x: number; z: number } }> } | null };
          };
        };
        const markers = w.__worldDebug.getMarkerDebug();
        const localId = w.__netDebug.getDebug().playerId;
        const snap = w.__netDebug.session.getLatestSnapshot();
        const nameplates = markers.entries.filter((e) => e.kind === 'nameplate');
        const localMarker = nameplates.some((e) => e.key === `nameplate:${localId}`);
        let maxDrift = 0;
        for (const entry of nameplates) {
          const id = Number(entry.key.split(':')[1]);
          const entity = snap?.entities.find((e) => e.id === id);
          if (!entity) continue;
          const drift = Math.hypot(entry.pos.x - entity.pos.x, entry.pos.z - entity.pos.z);
          if (drift > maxDrift) maxDrift = drift;
        }
        return { localMarker, maxDrift, active: markers.active, created: markers.created };
      });
      expect(markerCheck.localMarker).toBe(false);
      expect(markerCheck.maxDrift).toBeLessThan(4);

      // Room capacity <=32: fill until the server queues the 33rd client.
      let overflow: HeadlessClient | null = null;
      let overflowAck: HandshakeAck | null = null;
      for (let attempt = 0; attempt < 40 && !overflowAck; attempt += 1) {
        const acct = await createAccount(api, `hx${attempt}`);
        const extra = new HeadlessClient(wsURL, acct.accessToken, roomId);
        const ack = await extra.connect();
        expect(ack.accepted).toBe(true);
        if (ack.queued) {
          overflow = extra;
          overflowAck = ack;
          break;
        }
        extras.push(extra);
      }
      expect(extras.length).toBe(23);
      expect(overflowAck?.queued).toBe(true);
      expect(overflowAck?.queuePosition).toBe(1);
      await expect
        .poll(async () => {
          const list = await fetchServers(api, accessToken);
          const r = list.find((s) => s.id === roomId);
          return r ? `${r.players}/${r.maxPlayers}/${r.status}` : '';
        }, { timeout: 10_000 })
        .toBe('32/32/full');
      overflow?.close();
      for (const c of extras) c.close();
      extras.length = 0;
      await expect
        .poll(async () => {
          const list = await fetchServers(api, accessToken);
          const r = list.find((s) => s.id === roomId);
          return r ? r.players : 0;
        }, { timeout: 10_000 })
        .toBe(9);

      // Match must settle within the short E2E duration (configured on the stack).
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug: { getDebug: () => { match: { status: number; durationMs: number } | null } };
            }).__netDebug.getDebug();
            return d.match ? { status: d.match.status, durationMs: d.match.durationMs } : null;
          }),
          { timeout: 30_000 },
        )
        .not.toBeNull();
      const durationMs = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { match: { durationMs: number } | null } };
        }).__netDebug.getDebug();
        return d.match?.durationMs ?? 0;
      });
      expect(durationMs).toBeGreaterThan(0);
      expect(durationMs).toBeLessThanOrEqual(150_000);
      await expect(page.getByTestId('match-status')).toHaveText(/对局已结束/, { timeout: 120_000 });
      await expect(page.getByTestId('match-result')).toBeVisible();
      await expect(page.getByTestId('match-timer')).toHaveText('0:00');
      const finalState = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { match: { status: number; winner: number; reason: string; team: number; elapsedMs: number } | null; feed: Array<{ text: string }> } };
        }).__netDebug.getDebug();
        return d;
      });
      expect(finalState.match?.status).toBe(MatchStatus.Finished);
      expect(['tickets_depleted', 'time_limit', 'time_limit_tie', 'overtime_tickets']).toContain(
        finalState.match?.reason,
      );
      expect(finalState.feed.some((e) => e.text.includes('对局结束'))).toBe(true);
      // Event-level kill/capture feed path is also verified via headless events.
      const headlessSawMatchEnd = headless.some((c) =>
        c.events.some((e) => e.kind === EventKind.MatchEnded),
      );
      expect(headlessSawMatchEnd).toBe(true);

      // T16: settlement overlay appears, then the async game->api report is
      // persisted and queryable via /api/me/stats + /api/players/{id}/stats.
      await expect(page.getByTestId('match-settlement')).toBeVisible({ timeout: 20_000 });
      type MatchStatsResponse = {
        userId: string;
        nickname: string;
        summary: {
          matches: number;
          wins: number;
          losses: number;
          draws: number;
          winRate: number;
          kills: number;
          deaths: number;
          score: number;
          captures: number;
        };
        recentMatches: Array<{
          matchId: string;
          map: string;
          mode: string;
          winner: number;
          reason: string;
          result: string;
          blueTickets: number;
          redTickets: number;
          durationMs: number;
          team: number;
          class: string;
          kills: number;
          deaths: number;
          score: number;
          captures: number;
        }>;
      };
      let myStats: MatchStatsResponse | null = null;
      await expect
        .poll(
          async () => {
            const res = await api.get('/api/me/stats', {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (res.status() !== 200) return 0;
            myStats = (await res.json()) as MatchStatsResponse;
            return myStats.recentMatches.length;
          },
          { timeout: 20_000, intervals: [300] },
        )
        .toBeGreaterThan(0);
      expect(myStats).not.toBeNull();
      const latest = myStats!.recentMatches[0];
      expect(latest.matchId.length).toBeGreaterThan(0);
      expect(latest.map).toBe('training-400m');
      expect(latest.mode).toBe('conquest');
      expect(latest.winner).toBe(finalState.match?.winner);
      expect(latest.reason).toBe(finalState.match?.reason);
      expect(latest.durationMs).toBeGreaterThan(0);
      expect(latest.team).toBe(finalState.match?.team);
      expect(latest.class).toBe('assault');
      expect(myStats!.summary.matches).toBeGreaterThanOrEqual(1);
      expect(myStats!.summary.kills).toBeGreaterThanOrEqual(latest.kills);

      // Permission/public endpoints: /api/me/stats requires JWT, player stats
      // are public for valid ids and 404 for invalid/unknown ids.
      const unauth = await api.get('/api/me/stats');
      expect(unauth.status()).toBe(401);
      const publicPlayer = await api.get(`/api/players/${userId}/stats`);
      expect(publicPlayer.status()).toBe(200);
      const publicBody = (await publicPlayer.json()) as MatchStatsResponse;
      expect(publicBody.userId).toBe(userId);
      expect(publicBody.nickname).toBe(nickname);
      expect(publicBody.summary).toEqual(myStats!.summary);
      expect(publicBody.recentMatches).toEqual(myStats!.recentMatches);
      expect((await api.get('/api/players/not-a-number/stats')).status()).toBe(404);
      expect((await api.get('/api/players/999999999999/stats')).status()).toBe(404);

      // Settlement page reflects the persisted record.
      await expect(page.getByTestId('settlement-save-status')).toContainText('战绩已入库', { timeout: 20_000 });
      const expectedWinner = latest.winner === 0 ? '平局' : `${latest.winner === 1 ? '蓝队' : '红队'}获胜`;
      await expect(page.getByTestId('settlement-result')).toContainText(expectedWinner);
      await expect(page.getByTestId('settlement-map-mode')).toContainText(`${latest.map} / ${latest.mode}`);
      await expect(page.getByTestId('settlement-kills')).toHaveText(String(latest.kills));
      await expect(page.getByTestId('settlement-deaths')).toHaveText(String(latest.deaths));
      await expect(page.getByTestId('settlement-score')).toHaveText(String(latest.score));
      await expect(page.getByTestId('settlement-captures')).toHaveText(String(latest.captures));
      await expect(page.getByTestId('settlement-class')).toHaveText(latest.class);
      const durationText = await page.getByTestId('settlement-duration').textContent();
      const dParts = (durationText ?? '0:0').split(':').map(Number);
      expect(Math.abs(dParts[0] * 60 + dParts[1] - Math.ceil(latest.durationMs / 1000))).toBeLessThanOrEqual(1);
      const blueText = await page.getByTestId('settlement-blue-tickets').textContent();
      const redText = await page.getByTestId('settlement-red-tickets').textContent();
      expect(Math.abs(Number(blueText) - latest.blueTickets)).toBeLessThanOrEqual(1);
      expect(Math.abs(Number(redText) - latest.redTickets)).toBeLessThanOrEqual(1);

      // Close the settlement overlay, open stats from settings and verify the
      // persisted numbers.
      await page.getByTestId('settlement-close').click();
      await expect(page.getByTestId('match-settlement')).toHaveCount(0);
      await page.getByTestId('open-settings').click();
      await page.getByTestId('settings-tab-stats').click();
      await page.getByTestId('stats-refresh').click();
      await expect(page.getByTestId('stats-matches')).toHaveText(String(myStats!.summary.matches), { timeout: 10_000 });
      await expect(page.getByTestId('stats-wins')).toHaveText(String(myStats!.summary.wins));
      await expect(page.getByTestId('stats-losses')).toHaveText(String(myStats!.summary.losses));
      await expect(page.getByTestId('stats-kills')).toHaveText(String(myStats!.summary.kills));
      await expect(page.getByTestId('stats-deaths')).toHaveText(String(myStats!.summary.deaths));
      await expect(page.getByTestId('stats-score')).toHaveText(String(myStats!.summary.score));
      await expect(page.getByTestId('stats-captures')).toHaveText(String(myStats!.summary.captures));
      const recentRow = page.getByTestId('recent-match-0');
      await expect(recentRow).toContainText(`${latest.map} / ${latest.mode}`);
      await expect(recentRow).toContainText(`击杀 ${latest.kills}`);
      await expect(recentRow).toContainText(`死亡 ${latest.deaths}`);
      await expect(recentRow).toContainText(`得分 ${latest.score}`);
      await expect(recentRow).toContainText(`占点 ${latest.captures}`);

      // Player lookup in the stats panel shows the same public data.
      await page.getByTestId('player-lookup-input').fill(userId);
      await page.getByTestId('player-lookup-submit').click();
      await expect(page.getByTestId('player-stats-nickname')).toHaveText(nickname);
      const playerPanel = page.getByTestId('player-stats');
      await expect(playerPanel.getByTestId('stats-matches')).toHaveText(String(myStats!.summary.matches));
      await expect(playerPanel.getByTestId('stats-kills')).toHaveText(String(myStats!.summary.kills));

      await page.getByTestId('settings-close').click();
      await stopBrowserAutoPlay(page);
      await page.getByTestId('hud-toggle').evaluate((el) => (el as HTMLElement).click());
      await expect(page.getByTestId('battle-hud')).toHaveCount(0);
      await page.getByTestId('hud-toggle').evaluate((el) => (el as HTMLElement).click());
      await expect(page.getByTestId('battle-hud')).toBeVisible();
    } finally {
      await stopBrowserAutoPlay(page).catch(() => {});
      for (const c of [...headless, ...extras]) c.close();
      if (previousTLSReject === undefined) {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      } else {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTLSReject;
      }
      await api.dispose();
    }
  });
});
