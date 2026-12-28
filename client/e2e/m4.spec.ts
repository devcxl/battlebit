import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  MessageType,
  PROTOCOL_VERSION,
  decodeAuthorityState,
  decodeHandshakeAck,
  decodeMatchState,
  decodeSnapshotHeader,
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

/** Minimal raw WebSocket headless client used for the mixed 2km match. */
class M4HeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  snapshots = 0;
  playerId = 0;
  seq = 0;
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
              clientVersion: 'e2e-m4',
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
      case MessageType.AuthorityState:
        this.authority = decodeAuthorityState(data);
        this.playerId = this.authority.playerId;
        break;
      case MessageType.Snapshot:
        this.snapshots += 1;
        try {
          decodeSnapshotHeader(data);
        } catch {
          // Header sniff only; snapshot decode is covered by other E2E suites.
        }
        break;
      case MessageType.MatchState:
        this.match = decodeMatchState(data);
        break;
      default:
        break;
    }
  }

  startInput(): void {
    if (this.inputTimer) return;
    this.inputTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      this.seq += 1;
      ws.send(
        copyBytes(
          encodeInput({
            seq: this.seq,
            clientTick: this.seq * 3,
            moveX: 0,
            moveZ: -1,
            yaw: 0,
            pitch: 0,
            buttons: this.seq % 8 === 0 ? Button.Fire : 0,
          }),
        ),
      );
    }, 50);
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

async function fetchServers(
  api: Awaited<ReturnType<typeof playwrightRequest.newContext>>,
  token: string,
): Promise<RoomRow[]> {
  const res = await api.get('/api/servers', { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  return (await res.json()).servers as RoomRow[];
}

test.describe('T41 M4 acceptance: 2km saltline-256 new map full loop', () => {
  test('2km world + 256 room + mixed browser/headless + placeholders + legacy map regression', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const username = `m4_${suffix}`;
    const nickname = `M4_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: M4HeadlessClient[] = [];
    const previousTLSReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      // 默认 URL（无 ?map）渲染 2km 官方地图，与房间模板一致；带 256 chunks 与完整调试元数据。
      await page.goto('/?debug=1');
      await page.waitForFunction(() => {
        const w = window as unknown as { __worldDebug?: { mapId: string; getStats: () => unknown } };
        return w.__worldDebug?.mapId === 'saltline-2km' && w.__worldDebug.getStats() != null;
      });
      const world = await page.evaluate(() => {
        const w = window as unknown as {
          __worldDebug: {
            mapId: string;
            getStats: () => {
              chunks: { total: number };
              drawCalls: number;
              triangles: number;
              budget: { withinBudget: boolean };
            } | null;
            getDebug: () => {
              enabled: boolean;
              counts: {
                collisionBoxes: number;
                destructibleBoxes: number;
                controlPoints: number;
                spawnZones: number;
                vehicleSpawns: number;
              };
            };
            getModelInfo: () => {
              characters: { fallback: boolean };
              vehicles: { fallback: boolean };
              weapon: { fallback: boolean };
            };
          };
        };
        return {
          mapId: w.__worldDebug.mapId,
          stats: w.__worldDebug.getStats(),
          debug: w.__worldDebug.getDebug(),
          models: w.__worldDebug.getModelInfo(),
        };
      });
      expect(world.mapId).toBe('saltline-2km');
      expect(world.stats?.chunks.total).toBe(256);
      expect(world.stats?.drawCalls).toBeLessThan(400);
      expect(world.stats?.triangles).toBeLessThan(600_000);
      expect(world.stats?.budget.withinBudget).toBe(true);
      expect(world.debug.enabled).toBe(true);
      expect(world.debug.counts.collisionBoxes).toBe(261);
      expect(world.debug.counts.destructibleBoxes).toBe(202);
      expect(world.debug.counts.controlPoints).toBe(5);
      expect(world.debug.counts.spawnZones).toBe(2);
      expect(world.debug.counts.vehicleSpawns).toBe(8);
      expect(world.models.characters.fallback).toBe(false);
      expect(world.models.vehicles.fallback).toBe(false);
      expect(world.models.weapon.fallback).toBe(false);

      // Browser login on the 2km page and real server list metadata (256 player pool).
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
      await expect(page.getByTestId('servers-panel')).toBeVisible();
      // The initial room may be empty/reclaimed; create the official
      // conquest-256 room on demand via quick join before inspecting it.
      const emptyLoc = page.locator('[data-testid="servers-empty"]');
      const listLoc = page.locator('[data-testid="server-list"]');
      await page
        .locator('[data-testid="servers-empty"], [data-testid="server-list"]')
        .first()
        .waitFor({ state: 'visible', timeout: 10_000 });
      if ((await emptyLoc.count()) > 0 && (await emptyLoc.isVisible())) {
        await page.getByTestId('net-connect').click();
        await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('join-joined')).toContainText('已加入服务器');
        await page.getByTestId('game-menu-button').click();
        await page.getByTestId('net-disconnect').click();
        await expect(page.getByTestId('lobby-panel')).toBeVisible();
        await expect(page.getByTestId('join-status')).toHaveCount(0);
      }

      let servers: RoomRow[] = [];
      await expect
        .poll(async () => {
          servers = await fetchServers(api, accessToken);
          return servers.length;
        }, { timeout: 10_000 })
        .toBeGreaterThan(0);
      for (const s of servers) {
        expect(s.map).toBe('saltline-2km');
        expect(s.mode).toBe('conquest-256');
        expect(s.maxPlayers).toBe(256);
      }
      const room = servers[0];
      await expect(page.getByTestId(`server-${room.id}-count`)).toContainText('/ 256');

      // Browser joins the 256 room; snapshot includes 240 placeholders + other players.
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect(page.getByTestId('battle-hud')).toBeVisible();
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug?: {
                getDebug: () => {
                  entities: number;
                  match: { points: Array<{ id: string; owner: number }> } | null;
                  vehicles?: { vehicles: Array<{ type: string }> } | null;
                };
              };
            }).__netDebug?.getDebug();
            if (!d || !d.match) return null;
            return {
              entities: d.entities,
              points: d.match.points.length,
              vehicles: d.vehicles?.vehicles.length ?? 0,
            };
          }),
          { timeout: 15_000 },
        )
        .toMatchObject({ points: 5, vehicles: 8 });
      const joinDebug = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: {
            getDebug: () => {
              entities: number;
              roomId: string;
              entities: number;
            };
          };
        }).__netDebug.getDebug();
        return { entities: d.entities, roomId: d.roomId };
      });
      expect(joinDebug.entities).toBeGreaterThanOrEqual(240);
      expect(joinDebug.roomId).toBe(room.id);

      // Room map consistency: the client loads saltline-2km collision, its local
      // prediction is not clamped to ±199.65, and corrections do not spam.
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __netDebug?: {
                  session?: {
                    getDebug: () => {
                      mapId?: string;
                      displayedPos: { x: number; y: number; z: number } | null;
                      authoritativePos: { x: number; y: number; z: number } | null;
                      corrections: number;
                      lastCorrection: number;
                    };
                    getRoomMapId: () => string;
                    getLocalPose: () => { pos: { x: number; y: number; z: number } } | null;
                    world: { package: { mapId?: string }; playableSize: number };
                  };
                };
              };
              const s = w.__netDebug?.session;
              const d = s?.getDebug();
              if (!s || !d?.displayedPos || !d?.authoritativePos) return null;
              return {
                mapId: d.mapId,
                roomMapId: s.getRoomMapId(),
                collisionMap: s.world.package.mapId,
                playableSize: s.world.playableSize,
                displayedX: d.displayedPos.x,
                authoritativeX: d.authoritativePos.x,
                dx: Math.abs(d.displayedPos.x - d.authoritativePos.x),
                dz: Math.abs(d.displayedPos.z - d.authoritativePos.z),
                poseX: s.getLocalPose()?.pos.x ?? null,
                corrections: d.corrections,
                lastCorrection: d.lastCorrection,
              };
            }),
          { timeout: 15_000 },
        )
        .toMatchObject({
          mapId: 'saltline-2km',
          roomMapId: 'saltline-2km',
          collisionMap: 'saltline-2km',
          playableSize: 1536,
        });
      const syncBefore = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug?: {
            session?: {
              getDebug: () => {
                displayedPos: { x: number; z: number } | null;
                authoritativePos: { x: number; z: number } | null;
                corrections: number;
              };
              getLocalPose: () => { pos: { x: number } } | null;
            };
          };
        };
        const s = w.__netDebug?.session;
        const d = s?.getDebug();
        return {
          displayedX: d?.displayedPos?.x ?? 0,
          authoritativeX: d?.authoritativePos?.x ?? 0,
          dx: Math.abs((d?.displayedPos?.x ?? 0) - (d?.authoritativePos?.x ?? 0)),
          dz: Math.abs((d?.displayedPos?.z ?? 0) - (d?.authoritativePos?.z ?? 0)),
          poseX: s?.getLocalPose()?.pos.x ?? 0,
          corrections: d?.corrections ?? 0,
        };
      });
      // Blue spawn zone is x in [-716, -580] (red mirrored); old 400m collision clamped to ±199.65.
      expect(Math.abs(syncBefore.authoritativeX)).toBeGreaterThan(500);
      expect(Math.abs(syncBefore.displayedX)).toBeGreaterThan(500);
      expect(syncBefore.dx).toBeLessThan(2);
      expect(syncBefore.dz).toBeLessThan(2);
      expect(Math.abs(syncBefore.poseX)).toBeGreaterThan(500);

      // First-person camera/fire origin follows the same corrected position.
      await page.evaluate(() => {
        (window as unknown as { __worldDebug?: { setFirstPerson: (v: boolean) => void } }).__worldDebug?.setFirstPerson(true);
      });
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __worldDebug?: { getCamera: () => { position: [number, number, number] } };
                __netDebug?: { session?: { getLocalPose: () => { pos: { x: number; z: number } } | null } };
              };
              const cam = w.__worldDebug?.getCamera().position;
              const pose = w.__netDebug?.session?.getLocalPose()?.pos;
              if (!cam || !pose) return false;
              return Math.abs(cam[0] - pose.x) < 3 && Math.abs(cam[2] - pose.z) < 3;
            }),
          { timeout: 10_000 },
        )
        .toBe(true);
      await page.waitForTimeout(1500);
      const syncAfter = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug?: {
            session?: {
              getDebug: () => {
                displayedPos: { x: number } | null;
                authoritativePos: { x: number } | null;
                corrections: number;
                lastCorrection: number;
              };
            };
          };
        };
        const d = w.__netDebug?.session?.getDebug();
        return {
          dx: Math.abs((d?.displayedPos?.x ?? 0) - (d?.authoritativePos?.x ?? 0)),
          corrections: d?.corrections ?? 0,
          lastCorrection: d?.lastCorrection ?? 0,
        };
      });
      expect(syncAfter.dx).toBeLessThan(2);
      expect(syncAfter.corrections - syncBefore.corrections).toBeLessThan(5);
      expect(syncAfter.lastCorrection).toBeLessThan(1);
      await page.evaluate(() => {
        (window as unknown as { __worldDebug?: { setFirstPerson: (v: boolean) => void } }).__worldDebug?.setFirstPerson(false);
      });

      // Mixed headless clients (8) join the same 2km room.
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          const c = new M4HeadlessClient(wsURL, accessToken, room.id);
          await c.connect();
          headless.push(c);
        }),
      );
      for (const c of headless) c.startInput();
      await expect
        .poll(async () => {
          const list = await fetchServers(api, accessToken);
          return list.find((s) => s.id === room.id)?.players ?? 0;
        }, { timeout: 10_000 })
        .toBe(9);
      for (const c of headless) {
        await expect.poll(() => c.match?.points.length ?? 0, { timeout: 10_000 }).toBe(5);
        await expect.poll(() => c.snapshots, { timeout: 10_000 }).toBeGreaterThan(0);
      }

      // World markers reflect the 2km control points and model render path.
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const m = (window as unknown as {
              __worldDebug?: {
                getMarkerDebug: () => {
                  controlPoints: number;
                  nameplates: number;
                };
              };
            }).__worldDebug?.getMarkerDebug();
            return m ? { controlPoints: m.controlPoints, nameplates: m.nameplates } : null;
          }),
          { timeout: 15_000 },
        )
        .toMatchObject({ controlPoints: 5 });

      // Legacy 400m debug map still renders in the same client (regression).
      const legacyPage = await page.context().newPage();
      await legacyPage.goto('/?map=training-400m&debug=1');
      await legacyPage.waitForFunction(() => {
        const w = window as unknown as { __worldDebug?: { mapId: string; getStats: () => unknown } };
        return w.__worldDebug?.mapId === 'training-400m' && w.__worldDebug.getStats() != null;
      });
      const legacy = await legacyPage.evaluate(() => {
        const w = window as unknown as {
          __worldDebug: {
            getStats: () => { chunks: { total: number }; drawCalls: number; triangles: number } | null;
            getDebug: () => { counts: { collisionBoxes: number; controlPoints: number } };
          };
        };
        return { stats: w.__worldDebug.getStats(), debug: w.__worldDebug.getDebug() };
      });
      expect(legacy.stats?.chunks.total).toBe(16);
      expect(legacy.stats?.drawCalls).toBeLessThan(400);
      expect(legacy.stats?.triangles).toBeLessThan(600_000);
      expect(legacy.debug.counts.collisionBoxes).toBe(21);
      expect(legacy.debug.counts.controlPoints).toBe(3);
      await legacyPage.close();
    } finally {
      for (const c of headless) c.close();
      if (previousTLSReject === undefined) {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      } else {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTLSReject;
      }
      await api.dispose();
    }
  });
});
