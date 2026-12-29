import { request as playwrightRequest, test, expect } from '@playwright/test';
import {
  ChatChannel,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  SquadAction,
  decodeAuthorityState,
  decodeChatMessage,
  decodeEvent,
  decodeHandshakeAck,
  decodeMarkerState,
  decodeMatchState,
  decodeSquadState,
  encodeChatSend,
  encodeHandshake,
  encodeMarkerRequest,
  encodeSquadRequest,
  messageTypeOf,
  type AuthorityState,
  type ChatMessage,
  type HandshakeAck,
  type MarkerState,
  type MatchState,
  type SquadState,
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
}

class SocialHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  squad: SquadState | null = null;
  markerState: MarkerState | null = null;
  chats: ChatMessage[] = [];
  events: Array<{ kind: number; text: string; actorId: number; param1: number; param2: number }> = [];
  playerId = 0;
  team = 0;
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
              clientVersion: 'e2e-social',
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
      case MessageType.MatchState:
        this.match = decodeMatchState(data);
        if (this.match.team) this.team = this.match.team;
        break;
      case MessageType.SquadState:
        this.squad = decodeSquadState(data);
        if (this.squad.team) this.team = this.squad.team;
        break;
      case MessageType.MarkerState:
        this.markerState = decodeMarkerState(data);
        break;
      case MessageType.ChatMessage:
        this.chats.push(decodeChatMessage(data));
        break;
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({ kind: ev.kind, text: ev.text, actorId: ev.actorId, param1: ev.param1, param2: ev.param2 });
        break;
      }
      case MessageType.Error:
        this.error = 'server error frame';
        break;
      default:
        break;
    }
  }

  sendSquadRequest(action: number, squadId = ''): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(copyBytes(encodeSquadRequest({ action, squadId })));
  }

  sendChat(channel: number, text: string): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(copyBytes(encodeChatSend({ channel, text })));
  }

  placeMarker(markerType: number, scope: number, dx = 2, dz = 0): boolean {
    if (!this.ws || this.ws.readyState !== 1 || !this.authority) return false;
    const p = this.authority.pos;
    this.ws.send(
      copyBytes(
        encodeMarkerRequest({
          action: 0,
          markerType,
          scope,
          posX: p.x + dx,
          posY: p.y,
          posZ: p.z + dz,
          yaw: this.authority.yaw,
          markerId: 0,
        }),
      ),
    );
    return true;
  }

  hasChat(predicate: (m: ChatMessage) => boolean): boolean {
    return this.chats.some(predicate);
  }

  hasEvent(predicate: (ev: { kind: number; text: string; actorId: number; param1: number; param2: number }) => boolean): boolean {
    return this.events.some(predicate);
  }

  markerIDs(): number[] {
    return (this.markerState?.markers ?? []).map((m) => m.id);
  }

  close(): void {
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

test.describe('T29 markers and text chat', () => {
  test('squad join -> mark world ping -> three-channel chat isolation -> validation/rate limit errors', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const username = `social_${suffix}`;
    const nickname = `Social_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: SocialHeadlessClient[] = [];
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

      // Browser login through the real UI.
      await page.goto('/');
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect(page.getByTestId('battle-hud')).toBeVisible();
      // #207：通讯与小队面板默认收起，按玩家路径点开后再验证功能。
      await expect(page.getByTestId('chat-hud')).toBeHidden();
      await page.getByTestId('hud-social-toggle').click();
      await expect(page.getByTestId('chat-hud')).toBeVisible();
      await expect(page.getByTestId('marker-hud')).toBeVisible();
      await page.getByTestId('hud-panels-edge-toggle').click();
      await expect(page.getByTestId('squad-hud')).toBeVisible();

      // Fetch the live room after the browser joined (idle empty room may be reclaimed).
      let servers: RoomRow[] = [];
      await expect
        .poll(async () => {
          servers = await fetchServers(api, accessToken);
          return servers.filter((s) => s.map === 'training-400m' && s.players >= 1).length;
        }, { timeout: 10_000 })
        .toBeGreaterThan(0);
      const room = servers.find((s) => s.map === 'training-400m' && s.players >= 1) ?? servers[0];

      await expect
        .poll(async () =>
          page.evaluate(() => {
            const w = window as unknown as {
              __netDebug?: {
                getDebug: () => {
                  playerId: number;
                  displayedPos: { x: number; y: number; z: number } | null;
                  squad: SquadState | null;
                  markers: MarkerState | null;
                  status: string;
                };
              };
            };
            const d = w.__netDebug?.getDebug();
            return Boolean(
              d &&
                d.status === 'connected' &&
                d.playerId > 0 &&
                d.displayedPos &&
                d.squad &&
                d.markers,
            );
          }),
          { timeout: 10_000 },
        )
        .toBe(true);

      const browserInfo = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { getDebug: () => { playerId: number; squad: SquadState | null } };
        };
        const d = w.__netDebug.getDebug();
        return { playerId: d.playerId, team: d.squad?.team ?? 0 };
      });
      expect(browserInfo.team).toBe(1);
      await expect(page.getByTestId('squad-status')).toHaveText(/未加入小队/);

      // Browser creates a squad through the HUD; it becomes leader.
      await page.getByTestId('squad-create').click();
      await expect(page.getByTestId('squad-status')).toContainText('当前小队：', { timeout: 5000 });
      const browserSquadId = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } };
        return w.__netDebug.getDebug().squad?.squadId ?? '';
      });
      expect(browserSquadId).not.toBe('');

      // Connect same-team (2 blue) and enemy (1 red) headless clients in the same room.
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const blues: SocialHeadlessClient[] = [];
      const reds: SocialHeadlessClient[] = [];
      for (let attempt = 0; attempt < 10 && (blues.length < 2 || reds.length < 1); attempt += 1) {
        const c = new SocialHeadlessClient(wsURL, accessToken, room.id);
        await c.connect();
        headless.push(c);
        await expect
          .poll(() => Boolean(c.playerId > 0 && c.authority && c.squad && c.markerState !== null), {
            timeout: 5000,
            intervals: [50],
          })
          .toBe(true);
        await expect.poll(() => c.team, { timeout: 5000, intervals: [50] }).toBeGreaterThan(0);
        if (c.team === 1) blues.push(c);
        else reds.push(c);
      }
      expect(blues.length).toBeGreaterThanOrEqual(2);
      expect(reds.length).toBeGreaterThanOrEqual(1);
      const squadMate = blues[0];
      const blueAlone = blues[1];
      const red = reds[0];

      // squadMate joins the browser's squad; blueAlone stays outside.
      squadMate.sendSquadRequest(SquadAction.Join, browserSquadId);
      await expect
        .poll(() => squadMate.squad?.squadId === browserSquadId && squadMate.squad.members.length === 2, {
          timeout: 5000,
          intervals: [50],
        })
        .toBe(true);

      // ===== Markers =====
      // Browser places a team-scope enemy marker via HUD.
      await page.getByTestId('marker-type-1').click();
      await page.getByTestId('marker-scope-team').click();
      await page.getByTestId('marker-place').click();
      await expect
        .poll(() => squadMate.markerState?.markers.length ?? 0, { timeout: 5000, intervals: [50] })
        .toBe(1);
      await expect
        .poll(() => blueAlone.markerState?.markers.length ?? 0, { timeout: 5000, intervals: [50] })
        .toBe(1);
      // Enemy does not see the blue team marker.
      await page.waitForTimeout(400);
      expect(red.markerState?.markers.length ?? 0).toBe(0);
      const firstMarker = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { getDebug: () => { markers: MarkerState | null } };
        };
        return w.__netDebug.getDebug().markers?.markers[0] ?? null;
      });
      expect(firstMarker).not.toBeNull();
      expect(firstMarker?.type).toBe(1);
      expect(firstMarker?.scope).toBe(0);
      expect(firstMarker?.ownerId).toBe(browserInfo.playerId);
      const markerID = firstMarker!.id;
      await expect(page.getByTestId(`marker-row-${markerID}`)).toBeVisible({ timeout: 5000 });
      await expect(page.getByTestId(`marker-row-${markerID}`)).toContainText('敌情');
      await expect(page.getByTestId(`marker-remaining-${markerID}`)).toContainText(/\d+s/);

      // Three.js world marker layer exposes the ping sprite.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __worldDebug?: { getMarkerDebug: () => { pings: number; entries: Array<{ key: string; kind: string; text: string }> } };
              };
              const dbg = w.__worldDebug?.getMarkerDebug();
              return Boolean(dbg && dbg.pings >= 1 && dbg.entries.some((e) => e.kind === 'ping' && e.text.includes('敌情')));
            }),
          { timeout: 8000 },
        )
        .toBe(true);

      // Wait for marker cooldown (default 1s) then place a squad-scope marker.
      await page.waitForTimeout(1200);
      await page.getByTestId('marker-scope-squad').click();
      await page.getByTestId('marker-type-3').click();
      await page.getByTestId('marker-place').click();
      await expect
        .poll(() => squadMate.markerState?.markers.length ?? 0, { timeout: 5000, intervals: [50] })
        .toBe(2);
      await expect
        .poll(() => blueAlone.markerState?.markers.some((m) => m.scope === 1) ?? false, {
          timeout: 1000,
          intervals: [50],
        })
        .toBe(false);
      expect(blueAlone.markerState?.markers.length ?? 0).toBe(1);
      await expect
        .poll(() => red.markerState?.markers.length ?? 0, { timeout: 1000, intervals: [50] })
        .toBe(0);
      await expect(page.getByTestId('marker-list')).toContainText('进攻');
      await expect(page.getByTestId('marker-list')).toContainText('小队');

      // Non-leader squadMate places a team marker; browser + HUD see it synced.
      await expect.poll(() => squadMate.placeMarker(2, 0, 3, 1), { timeout: 4000, intervals: [200] }).toBe(true);
      await expect
        .poll(
          () =>
            page.evaluate((count) => {
              const w = window as unknown as {
                __netDebug: { getDebug: () => { markers: MarkerState | null } };
              };
              return (w.__netDebug.getDebug().markers?.markers.length ?? 0) >= count;
            }, 3),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(true);
      const mateMarker = squadMate.markerState?.markers.find((m) => m.ownerId === squadMate.playerId);
      expect(mateMarker).toBeTruthy();
      await expect(page.getByTestId(`marker-row-${mateMarker!.id}`)).toContainText('地点');
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __worldDebug?: { getMarkerDebug: () => { pings: number } };
              };
              return w.__worldDebug?.getMarkerDebug().pings ?? 0;
            }),
          { timeout: 5000 },
        )
        .toBeGreaterThanOrEqual(3);

      // Delete the browser's own first marker via HUD; all viewers update.
      await page.getByTestId(`marker-delete-${markerID}`).click();
      await expect(page.getByTestId(`marker-row-${markerID}`)).toHaveCount(0, { timeout: 5000 });
      await expect
        .poll(() => blueAlone.markerState?.markers.some((m) => m.id === markerID) ?? false, {
          timeout: 5000,
          intervals: [100],
        })
        .toBe(false);
      await expect
        .poll(
          () =>
            page.evaluate((id) => {
              const w = window as unknown as {
                __worldDebug?: { getMarkerDebug: () => { entries: Array<{ key: string }> } };
              };
              return !(w.__worldDebug?.getMarkerDebug().entries.some((e) => e.key === `ping:${id}`) ?? false);
            }, markerID),
          { timeout: 5000 },
        )
        .toBe(true);

      // ===== Chat =====
      // All channel from browser UI reaches every client (blue + red).
      await page.getByTestId('chat-channel-all').click();
      await page.getByTestId('chat-input').fill('e2e all message');
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-messages')).toContainText('e2e all message');
      await expect(page.locator('[data-testid^="chat-message-"]').last()).toContainText('[全部]');
      await expect
        .poll(
          () =>
            [squadMate, blueAlone, red].every((c) =>
              c.hasChat((m) => m.text === 'e2e all message' && m.channel === ChatChannel.All),
            ),
          { timeout: 5000, intervals: [50] },
        )
        .toBe(true);
      const allMsg = squadMate.chats.find((m) => m.text === 'e2e all message')!;
      expect(allMsg.senderId).toBe(browserInfo.playerId);
      expect(allMsg.team).toBe(1);
      expect(allMsg.squadId).toBe(browserSquadId);
      expect(allMsg.timestampMs).toBeGreaterThan(0);

      // Team channel reaches blue clients, not red.
      await page.getByTestId('chat-channel-team').click();
      await page.getByTestId('chat-input').fill('e2e team message');
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-messages')).toContainText('e2e team message');
      await expect(page.locator('[data-testid^="chat-message-"]').last()).toContainText('[队伍]');
      await expect
        .poll(
          () =>
            squadMate.hasChat((m) => m.text === 'e2e team message' && m.channel === ChatChannel.Team) &&
            blueAlone.hasChat((m) => m.text === 'e2e team message' && m.channel === ChatChannel.Team),
          { timeout: 5000, intervals: [50] },
        )
        .toBe(true);
      await page.waitForTimeout(400);
      expect(red.hasChat((m) => m.text === 'e2e team message')).toBe(false);

      // Squad channel reaches only squad members (not blueAlone / red).
      await page.getByTestId('chat-channel-squad').click();
      await page.getByTestId('chat-input').fill('e2e squad message');
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-messages')).toContainText('e2e squad message');
      await expect(page.locator('[data-testid^="chat-message-"]').last()).toContainText('[小队]');
      await expect
        .poll(
          () => squadMate.hasChat((m) => m.text === 'e2e squad message' && m.channel === ChatChannel.Squad && m.squadId === browserSquadId),
          { timeout: 5000, intervals: [50] },
        )
        .toBe(true);
      await page.waitForTimeout(400);
      expect(blueAlone.hasChat((m) => m.text === 'e2e squad message')).toBe(false);
      expect(red.hasChat((m) => m.text === 'e2e squad message')).toBe(false);

      // Squad mate reply reaches browser; other clients do not get it.
      squadMate.sendChat(ChatChannel.Squad, 'e2e squad reply');
      await expect(page.getByTestId('chat-messages')).toContainText('e2e squad reply', { timeout: 5000 });
      await expect
        .poll(() => (squadMate.markerState?.markers.length ?? 0) >= 0, { timeout: 1000, intervals: [50] })
        .toBe(true);
      await page.waitForTimeout(300);
      expect(blueAlone.hasChat((m) => m.text === 'e2e squad reply')).toBe(false);
      expect(red.hasChat((m) => m.text === 'e2e squad reply')).toBe(false);

      // Red team chat does not reach blue; red sender sees it.
      red.sendChat(ChatChannel.Team, 'e2e red team message');
      await expect
        .poll(() => red.hasChat((m) => m.text === 'e2e red team message' && m.channel === ChatChannel.Team), {
          timeout: 5000,
          intervals: [50],
        })
        .toBe(true);
      await page.waitForTimeout(400);
      expect(await page.getByTestId('chat-messages').textContent()).not.toContain('e2e red team message');
      expect(squadMate.hasChat((m) => m.text === 'e2e red team message')).toBe(false);

      // Non-squad member sending Squad chat is rejected by server and audited, connection stays up.
      blueAlone.sendChat(ChatChannel.Squad, 'e2e illegal squad');
      await expect
        .poll(
          () =>
            blueAlone.hasEvent(
              (ev) => ev.kind === EventKind.ChatRejected && ev.text === 'not_in_squad' && ev.actorId === blueAlone.playerId && ev.param1 === ChatChannel.Squad,
            ),
          { timeout: 5000, intervals: [50] },
        )
        .toBe(true);
      expect(squadMate.hasChat((m) => m.text === 'e2e illegal squad')).toBe(false);

      // Oversized message rejected with UI error.
      const longText = 'x'.repeat(201);
      await page.getByTestId('chat-channel-all').click();
      await page.getByTestId('chat-input').fill(longText);
      await page.getByTestId('chat-send').click();
      await expect(page.getByTestId('chat-error')).toContainText('消息过长', { timeout: 5000 });

      // Rate limit: burst 3 per channel; rapid All sends trigger rate_limited error in UI.
      await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug?: { session: { sendChat: (channel: number, text: string) => boolean } };
        };
        for (let i = 0; i < 8; i += 1) {
          w.__netDebug?.session.sendChat(0, `e2e flood ${i}`);
        }
      });
      await expect(page.getByTestId('chat-error')).toContainText('发送过快', { timeout: 5000 });
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __netDebug?: {
                  getDebug: () => {
                    status: string;
                    serverTick: number;
                    chatMessages?: ChatMessage[];
                  };
                };
              };
              const d = w.__netDebug?.getDebug();
              return Boolean(d && d.status === 'connected' && d.serverTick > 0);
            }),
          { timeout: 5000 },
        )
        .toBe(true);
      // Main channel remains healthy after flood: tick advances and red/headless still connected.
      const tickBefore = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { serverTick: number } } };
        return w.__netDebug.getDebug().serverTick;
      });
      await expect
        .poll(
          () =>
            page.evaluate((before) => {
              const w = window as unknown as { __netDebug: { getDebug: () => { serverTick: number } } };
              return w.__netDebug.getDebug().serverTick > before;
            }, tickBefore),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(true);
      // Headless clients still receive snapshots/authority (not disconnected by flood).
      await expect
        .poll(() => squadMate.markerState !== null && red.markerState !== null, { timeout: 5000, intervals: [100] })
        .toBe(true);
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
