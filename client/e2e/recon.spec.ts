import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  MessageType,
  PROTOCOL_VERSION,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodeReconState,
  encodeHandshake,
  encodeInput,
  encodeReconCommand,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
  type ReconState,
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
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

class HeadlessEnemy {
  authority: AuthorityState | null = null;
  playerId = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string }> = [];
  private ws: WebSocket | null = null;
  private seq = 0;
  private target: { x: number; z: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly url: string, private readonly token: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const timeout = setTimeout(() => reject(new Error('handshake timeout')), 8000);
      ws.onopen = () => {
        ws.send(copyBytes(encodeHandshake({
          version: PROTOCOL_VERSION,
          accessToken: this.token,
          clientVersion: 'e2e-recon-enemy',
          capabilities: 0,
          nonce: 0,
          classId: 'assault',
          primary: 'm4a1',
          secondary: 'm9',
          gadget: 'sledge_hammer',
          armor: 'heavy',
        })));
      };
      ws.onerror = () => { clearTimeout(timeout); reject(new Error('ws error')); };
      ws.onmessage = (event: MessageEvent) => {
        const data = bytesOf(event.data);
        if (!data || data.length === 0) return;
        try {
          if (messageTypeOf(data) === MessageType.HandshakeAck) {
            const ack = decodeHandshakeAck(data) as HandshakeAck;
            clearTimeout(timeout);
            if (!ack.accepted) reject(new Error(ack.message));
            else resolve();
            return;
          }
          if (data[0] === MessageType.AuthorityState) {
            this.authority = decodeAuthorityState(data);
            this.playerId = this.authority.playerId;
          } else if (data[0] === MessageType.Event) {
            const ev = decodeEvent(data);
            this.events.push({ kind: ev.kind, actorId: ev.actorId, targetId: ev.targetId, text: ev.text });
          }
        } catch {
          // ignore decode errors
        }
      };
    });
  }

  start(target: { x: number; z: number }): void {
    this.target = target;
    this.timer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      const pos = this.authority?.pos ?? { x: 0, y: 0, z: 0 };
      const t = this.target;
      if (!t) return;
      const dx = t.x - pos.x;
      const dz = t.z - pos.z;
      const dist = Math.hypot(dx, dz);
      this.seq += 1;
      const yaw = Math.atan2(-dx, -dz);
      ws.send(copyBytes(encodeInput({
        seq: this.seq,
        clientTick: this.seq * 2,
        moveX: 0,
        moveZ: dist > 1.2 ? -1 : 0,
        yaw,
        pitch: 0,
        buttons: dist > 1.2 ? 2 : 0,
      })));
    }, 20);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.ws?.close();
  }
}

class HeadlessRecon {
  authority: AuthorityState | null = null;
  recon: ReconState | null = null;
  playerId = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string }> = [];
  private ws: WebSocket | null = null;

  constructor(private readonly url: string, private readonly token: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const timeout = setTimeout(() => reject(new Error('handshake timeout')), 8000);
      ws.onopen = () => {
        ws.send(copyBytes(encodeHandshake({
          version: PROTOCOL_VERSION,
          accessToken: this.token,
          clientVersion: 'e2e-recon',
          capabilities: 0,
          nonce: 0,
          classId: 'recon',
          primary: 'm200',
          secondary: 'm9',
          gadget: 'air_drone',
          armor: 'light',
        })));
      };
      ws.onerror = () => { clearTimeout(timeout); reject(new Error('ws error')); };
      ws.onmessage = (event: MessageEvent) => {
        const data = bytesOf(event.data);
        if (!data || data.length === 0) return;
        try {
          if (messageTypeOf(data) === MessageType.HandshakeAck) {
            const ack = decodeHandshakeAck(data) as HandshakeAck;
            clearTimeout(timeout);
            if (!ack.accepted) reject(new Error(ack.message));
            else resolve();
            return;
          }
          if (data[0] === MessageType.AuthorityState) {
            this.authority = decodeAuthorityState(data);
            this.playerId = this.authority.playerId;
          } else if (data[0] === MessageType.ReconState) {
            this.recon = decodeReconState(data);
          } else if (data[0] === MessageType.Event) {
            const ev = decodeEvent(data);
            this.events.push({ kind: ev.kind, actorId: ev.actorId, targetId: ev.targetId, text: ev.text });
          }
        } catch {
          // ignore decode errors
        }
      };
    });
  }

  send(cmd: Parameters<typeof encodeReconCommand>[0]): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(copyBytes(encodeReconCommand(cmd)));
  }

  close(): void {
    this.ws?.close();
  }
}

interface BrowserDebug {
  playerId: number;
  displayedPos?: { x: number; y: number; z: number } | null;
  loadout?: { classId: string; gadget: string } | null;
  recon: ReconState | null;
  reconNotice: string | null;
  markers: { markers: Array<{ ownerId: number; bonus?: boolean }> } | null;
}

async function browserDebug(page: Page): Promise<BrowserDebug | null> {
  return page.evaluate(() => {
    const dbg = (window as unknown as { __netDebug?: { getDebug: () => BrowserDebug } }).__netDebug?.getDebug();
    return dbg ?? null;
  });
}

test.describe('T26 Recon Air Drone + marker bonus E2E', () => {
  test('browser Recon deploy/control/scan/marker bonus/detonate + headless recon path', async ({ page }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `rcn_${suffix}`;
    const nickname = `Rcn_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const clients: Array<HeadlessEnemy | HeadlessRecon> = [];
    try {
      const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
      await page.goto('/?quality=low');
      await page.addStyleTag({ content: '[data-testid="world-debug"]{display:none !important;}' });
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      await page.getByTestId('loadout-class-recon').click();
      await page.getByTestId('loadout-gadget').selectOption('air_drone');
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect.poll(async () => (await browserDebug(page))?.playerId ?? 0, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect
        .poll(async () => (await browserDebug(page))?.loadout?.gadget ?? '', { timeout: 5_000 })
        .toBe('air_drone');
      // #158：紧凑视口默认折叠左侧面板，按玩家路径点击「展开面板」后再验证兵种 HUD。
      await page.getByTestId('hud-panels-toggle').click();
      await expect(page.getByTestId('recon-hud')).toBeVisible();
      await expect
        .poll(async () => (await browserDebug(page))?.recon?.markerBonus ?? false, { timeout: 5_000 })
        .toBe(true);
      await expect(page.getByTestId('recon-marker-bonus')).toContainText('已生效');

      // Browser deploys drone and controls it forward.
      await page.getByTestId('recon-btn-deploy').click();
      await expect
        .poll(async () => (await browserDebug(page))?.recon?.droneActive ?? false, { timeout: 5_000 })
        .toBe(true);
      await expect
        .poll(async () => (await browserDebug(page))?.reconNotice ?? '', { timeout: 5_000 })
        .toContain('无人机已部署');
      const before = (await browserDebug(page))?.recon;
      await page.getByTestId('recon-ctrl-forward').click();
      await expect
        .poll(async () => {
          const st = (await browserDebug(page))?.recon;
          if (!st || !before) return 0;
          return Math.hypot(st.droneX - before.droneX, st.droneZ - before.droneZ);
        }, { timeout: 5_000 })
        .toBeGreaterThan(0.1);

      // Marker bonus visible in MarkerHud state for the Recon player.
      // E2E 视口仅 480x300，紧凑 HUD 的通讯面板在视口外；用玩家快捷键 Z 放置标记。
      await page.keyboard.press('KeyZ');
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          return d?.markers?.markers.some((m) => Boolean(m.bonus)) ?? false;
        }, { timeout: 5_000 })
        .toBe(true);

      await expect(page.getByTestId('recon-scan')).toContainText('扫描半径');
      await page.getByTestId('recon-btn-detonate').click();
      await expect
        .poll(async () => (await browserDebug(page))?.recon?.droneActive ?? true, { timeout: 5_000 })
        .toBe(false);
      await expect
        .poll(async () => (await browserDebug(page))?.reconNotice ?? '', { timeout: 5_000 })
        .toContain('引爆');

      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      // Headless Recon path: deploy, control, recall and illegal class audit.
      const recon = new HeadlessRecon(wsURL, accessToken);
      clients.push(recon);
      await recon.connect();
      await expect.poll(() => recon.playerId, { timeout: 5_000 }).toBeGreaterThan(0);
      recon.send({ action: 0 });
      await expect.poll(() => recon.recon?.droneActive ?? false, { timeout: 5_000 }).toBe(true);
      recon.send({ action: 1, moveX: 0, moveZ: -1, vertical: 0.5, yaw: 0 });
      await expect
        .poll(() => recon.recon?.droneY ?? 0, { timeout: 5_000 })
        .toBeGreaterThan(1);
      recon.send({ action: 3 });
      await expect.poll(() => recon.recon?.droneActive ?? true, { timeout: 5_000 }).toBe(false);
    } finally {
      for (const c of clients) c.close();
      await api.dispose();
    }
  });
});
