import { request as playwrightRequest, test, expect } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  SquadAction,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodeMatchState,
  decodeSquadState,
  encodeHandshake,
  encodeInput,
  encodeSquadRequest,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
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

class SquadHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  squad: SquadState | null = null;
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
              clientVersion: 'e2e-squad',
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
        break;
      case MessageType.SquadState:
        this.squad = decodeSquadState(data);
        break;
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({ kind: ev.kind, text: ev.text, actorId: ev.actorId });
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

  hasEvent(predicate: (ev: { kind: number; text: string; actorId: number }) => boolean): boolean {
    return this.events.some(predicate);
  }

  startWalkForward(): void {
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
            buttons: Button.Sprint,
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

test.describe('T27 squad system', () => {
  test('create/join/leave, member HUD status, full rejection and cross-client consistency', async ({ page }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const username = `squad_${suffix}`;
    const nickname = `Squad_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: SquadHeadlessClient[] = [];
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
      // The pool may reclaim an idle empty room; fetch the room list after
      // joining so the browser's live room is present.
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
              __netDebug?: { getDebug: () => { playerId: number; match: { team: number } | null; squad: SquadState | null } };
            };
            const d = w.__netDebug?.getDebug();
            return Boolean(d && d.playerId > 0 && d.match && d.squad);
          }),
          { timeout: 10_000 },
        )
        .toBe(true);

      const browserInfo = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { playerId: number; match: { team: number } | null } } };
        const d = w.__netDebug.getDebug();
        return { playerId: d.playerId, team: d.match?.team ?? 0 };
      });
      expect(browserInfo.team).toBe(1); // first client in an empty room is blue
      await expect(page.getByTestId('squad-hud')).toBeVisible();
      await expect(page.getByTestId('squad-status')).toHaveText(/未加入小队/);

      // Connect same-team (blue) headless teammates until 8 blue players exist.
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const roomId = room.id;
      const blue: SquadHeadlessClient[] = [];
      for (let attempt = 0; attempt < 24 && blue.length < 8; attempt += 1) {
        const c = new SquadHeadlessClient(wsURL, accessToken, roomId);
        await c.connect();
        headless.push(c);
        await expect
          .poll(() => Boolean(c.playerId > 0 && c.match && c.squad), { timeout: 5000, intervals: [50] })
          .toBe(true);
        if (c.match?.team === 1) blue.push(c);
      }
      expect(blue.length).toBe(8);

      // First blue headless creates a squad; remaining 7 join to fill it (8/8).
      const creator = blue[0];
      creator.sendSquadRequest(SquadAction.Create);
      await expect
        .poll(() => creator.squad?.squadId ?? '', { timeout: 5000, intervals: [50] })
        .not.toBe('');
      const fullSquadId = creator.squad!.squadId;
      for (const member of blue.slice(1)) {
        member.sendSquadRequest(SquadAction.Join, fullSquadId);
      }
      await expect
        .poll(() => {
          const st = creator.squad;
          return Boolean(st && st.members.length === 8 && st.squads.some((s) => s.id === fullSquadId && s.full));
        }, { timeout: 5000, intervals: [50] })
        .toBe(true);

      // Browser sees the full squad listed with a disabled "已满" join button.
      await expect(page.getByTestId(`squad-row-${fullSquadId}`)).toHaveAttribute('data-full', 'true');
      await expect(page.getByTestId(`squad-join-${fullSquadId}`)).toBeDisabled();
      await expect(page.getByTestId(`squad-join-${fullSquadId}`)).toHaveText('已满');

      // Illegal join of the full squad is rejected by the server and shows a UI error.
      await page.evaluate(
        ({ id, action }) => {
          const w = window as unknown as {
            __netDebug?: { session: { sendSquadRequest: (action: number, squadId?: string) => boolean } };
          };
          w.__netDebug?.session.sendSquadRequest(action, id);
        },
        { id: fullSquadId, action: SquadAction.Join },
      );
      await expect(page.getByTestId('squad-error')).toContainText('小队已满员', { timeout: 5000 });
      await expect
        .poll(() =>
          creator.hasEvent(
            (ev) => ev.kind === EventKind.SquadRequestDenied && ev.text === 'squad_full' && ev.actorId === browserInfo.playerId,
          ),
        )
        .toBe(true);
      expect(await page.evaluate(() => document.querySelector('[data-testid="squad-error"]')?.textContent ?? '')).toContain('小队已满员');

      // Browser creates its own squad via the HUD action button.
      await page.getByTestId('squad-create').click();
      await expect(page.getByTestId('squad-status')).toContainText('当前小队：', { timeout: 5000 });
      await expect(page.getByTestId('squad-member-' + browserInfo.playerId)).toBeVisible();
      const browserSquadId = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } };
        return w.__netDebug.getDebug().squad?.squadId ?? '';
      });
      expect(browserSquadId).not.toBe('');
      expect(browserSquadId).not.toBe(fullSquadId);
      const leaderRow = page.getByTestId('squad-member-' + browserInfo.playerId);
      await expect(leaderRow).toHaveAttribute('data-leader', 'true');
      await expect(leaderRow).toHaveAttribute('data-status', 'alive');
      await expect(leaderRow).toContainText('队长');
      await expect(leaderRow).toContainText('存活');
      await expect(leaderRow).toContainText('突击兵');
      await expect(leaderRow).toContainText('位置');

      // One blue teammate leaves the full squad and joins the browser's squad.
      const joiner = blue[1];
      joiner.sendSquadRequest(SquadAction.Leave);
      await expect
        .poll(() => joiner.squad?.squadId ?? 'x', { timeout: 5000, intervals: [50] })
        .toBe('');
      joiner.sendSquadRequest(SquadAction.Join, browserSquadId);
      await expect
        .poll(
          () =>
            joiner.squad?.squadId === browserSquadId &&
            joiner.squad.members.length === 2 &&
            joiner.squad.leaderId === browserInfo.playerId,
          { timeout: 5000, intervals: [50] },
        )
        .toBe(true);

      // Browser HUD shows the new member's live status/position, consistent with server state.
      const memberRow = page.getByTestId(`squad-member-${joiner.playerId}`);
      await expect(memberRow).toBeVisible({ timeout: 5000 });
      await expect(memberRow).toHaveAttribute('data-leader', 'false');
      await expect(memberRow).toHaveAttribute('data-status', 'alive');
      await expect(memberRow).toContainText('存活');
      await expect(memberRow).toContainText('突击兵');
      await expect(memberRow).toContainText('距离');
      await expect(page.getByTestId('squad-status')).toContainText('队长：玩家#' + browserInfo.playerId);

      // The joining headless client also sees the browser's authoritative leader/status state.
      joiner.startWalkForward();
      await expect
        .poll(async () => {
          const text = (await memberRow.textContent()) ?? '';
          return /距离 \d+m/.test(text) && text.includes('位置');
        }, { timeout: 5000, intervals: [100] })
        .toBe(true);
      expect(joiner.squad?.leaderId).toBe(browserInfo.playerId);
      const browserMember = joiner.squad?.members.find((m) => m.playerId === browserInfo.playerId);
      expect(browserMember?.leader).toBe(true);
      expect(browserMember?.alive).toBe(true);

      // Browser leaves via HUD button; leadership transfers to the sole remaining member with no residue.
      await page.getByTestId('squad-leave').click();
      await expect(page.getByTestId('squad-status')).toHaveText(/未加入小队/, { timeout: 5000 });
      await expect(page.getByTestId(`squad-member-${browserInfo.playerId}`)).toHaveCount(0);
      await expect
        .poll(() => joiner.squad?.squadId === browserSquadId && joiner.squad.leaderId === joiner.playerId, {
          timeout: 5000,
          intervals: [50],
        })
        .toBe(true);
      await expect
        .poll(async () => {
          const w = await page.evaluate((id) => {
            const dbg = (window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } }).__netDebug.getDebug();
            return dbg.squad?.squads.some((s) => s.id === id) ?? false;
          }, browserSquadId);
          return w;
        })
        .toBe(true);
      await expect(page.getByTestId(`squad-join-${browserSquadId}`)).toBeEnabled();

      // Last member leaves: squad disbanded and removed from browser's team list.
      joiner.sendSquadRequest(SquadAction.Leave);
      await expect
        .poll(async () => {
          const gone = await page.evaluate((id) => {
            const dbg = (window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } }).__netDebug.getDebug();
            return !(dbg.squad?.squads.some((s) => s.id === id) ?? false);
          }, browserSquadId);
          return gone && (joiner.squad?.squadId ?? '') === '';
        }, { timeout: 5000, intervals: [100] })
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
