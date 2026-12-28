import { request as playwrightRequest, test, expect } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

function uniqueSuffix(): string {
  const time = Date.now().toString(36).slice(-6);
  const rand = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${time}${rand}`;
}

interface ServerRow {
  id: string;
  map: string;
  mode: string;
  players: number;
  maxPlayers: number;
  status: string;
  queue: number;
}

function encodeRoomHandshake(accessToken: string, roomId: string): Uint8Array {
  const encoder = new TextEncoder();
  const varint = (value: number): number[] => {
    const out: number[] = [];
    let v = value;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    return out;
  };
  const bytesField = (tag: number, value: string): number[] => {
    const bytes = Array.from(encoder.encode(value));
    return [tag, ...varint(bytes.length), ...bytes];
  };
  return new Uint8Array([
    1,
    8,
    ...varint(1),
    ...bytesField(0x12, accessToken),
    ...bytesField(0x1a, 'e2e-fill'),
    ...bytesField(0x32, roomId),
  ]);
}

function openGatewaySocket(url: string, frame: Uint8Array): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const timer = setTimeout(() => reject(new Error('gateway socket timeout')), 5000);
    ws.onopen = () => ws.send(frame);
    ws.onmessage = (event) => {
      const data = event.data;
      if (data instanceof ArrayBuffer ? data.byteLength > 0 : true) {
        clearTimeout(timer);
        resolve(ws);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('gateway socket error'));
    };
  });
}

test.describe('server list, join and queue flow', () => {
  test('login → server list → join → fill room → queue → promoted on slot', async ({ page }) => {
    test.setTimeout(60_000);
    const suffix = uniqueSuffix();
    const username = `srv_${suffix}`;
    const nickname = `Srv_${suffix}`;
    const password = 'Passw0rd123';

    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const fillers: WebSocket[] = [];
    const previousTLSReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);

      await page.goto('/');
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;
      const authHeaders = { Authorization: `Bearer ${accessToken}` };

      const fetchServers = async (): Promise<ServerRow[]> => {
        const res = await api.get('/api/servers', { headers: authHeaders });
        expect(res.status()).toBe(200);
        return (await res.json()).servers as ServerRow[];
      };

      // Logged-in users see the live official room list. If the initial empty
      // room was already reclaimed, quick-join lazily creates one on demand.
      await expect(page.getByTestId('servers-panel')).toBeVisible();
      await expect
        .poll(async () => {
          if (await page.getByTestId('server-list').isVisible()) return 'list';
          if (await page.getByTestId('servers-empty').isVisible()) return 'empty';
          return '';
        })
        .not.toBe('');
      const leaveRoomToLobby = async () => {
        await page.getByTestId('game-menu-button').click();
        await page.getByTestId('net-disconnect').click();
        await expect(page.getByTestId('lobby-panel')).toBeVisible();
        await expect(page.getByTestId('join-status')).toHaveCount(0);
      };
      if (await page.getByTestId('servers-empty').isVisible()) {
        await page.getByTestId('net-connect').click();
        await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('join-joined')).toContainText('已加入服务器');
        await leaveRoomToLobby();
      }

      let servers: ServerRow[] = [];
      await expect
        .poll(async () => {
          servers = await fetchServers();
          return servers.length;
        }, { timeout: 10_000 })
        .toBeGreaterThan(0);
      const room = servers[0];
      expect(room.map).toBeTruthy();
      expect(room.mode).toBeTruthy();
      await expect(page.getByTestId(`server-${room.id}-count`)).toBeVisible();

      // Join the room through the single join flow: enters first person gameplay directly.
      await page.getByTestId(`join-${room.id}`).click();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('join-joined')).toContainText(room.id);
      await leaveRoomToLobby();

      // Wait for live list to reflect the leave and fill remaining slots with
      // headless WebSocket gateway sessions using the same access token.
      await expect
        .poll(
          async () => {
            const list = await fetchServers();
            return list.find((s) => s.id === room.id)?.players ?? -1;
          },
          { timeout: 10_000 },
        )
        .toBe(0);
      const need = Math.max(0, room.maxPlayers);
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const frame = encodeRoomHandshake(accessToken, room.id);
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const opened = await Promise.all(
        Array.from({ length: need }, () => openGatewaySocket(wsURL, frame)),
      );
      fillers.push(...opened);
      await expect
        .poll(
          async () => {
            const list = await fetchServers();
            return list.find((s) => s.id === room.id)?.status ?? '';
          },
          { timeout: 10_000 },
        )
        .toBe('full');

      // Joining a full room queues the browser client.
      await page.getByTestId(`join-${room.id}`).click();
      await expect(page.getByTestId('join-queued')).toContainText('排队中');

      // Free one slot; the queued browser session is promoted into the room.
      fillers.pop()?.close();
      await expect(page.getByTestId('battle-hud')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('join-joined')).toContainText(room.id, { timeout: 10_000 });
      await leaveRoomToLobby();
    } finally {
      for (const ws of fillers) {
        try {
          ws.close();
        } catch {
          // Ignore cleanup errors.
        }
      }
      if (previousTLSReject === undefined) {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      } else {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTLSReject;
      }
      await api.dispose();
    }
  });
});
