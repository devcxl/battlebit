import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PlaceableAction,
  PROTOCOL_VERSION,
  SpecialAction,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodePlaceablesState,
  decodeSpecialState,
  encodeHandshake,
  encodeInput,
  encodePlaceablesCommand,
  encodeSpecialCommand,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
  type PlaceablesState,
  type SpecialState,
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

interface HeadlessLoadout {
  classId: string;
  gadget: string;
  primary?: string;
  secondary?: string;
  armor?: string;
}

/** Raw Node WebSocket headless client exercising T25 special equipment frames. */
class HeadlessSpecialClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  special: SpecialState | null = null;
  placeables: PlaceablesState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string; param1: number; param2: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private target: { x: number; z: number } | null = null;
  private look: { yaw?: number; pitch?: number } = {};
  private lastMoveX = 0;
  private lastMoveZ = 0;
  private lastMoveAt = 0;
  private avoidUntil = 0;
  private avoidSign = 1;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly roomId: string,
    private readonly loadout: HeadlessLoadout,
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
              clientVersion: 'e2e-special',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
              classId: this.loadout.classId,
              primary: this.loadout.primary ?? '',
              secondary: this.loadout.secondary ?? '',
              gadget: this.loadout.gadget,
              armor: this.loadout.armor ?? '',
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
      case MessageType.SpecialState: {
        this.special = decodeSpecialState(data);
        break;
      }
      case MessageType.PlaceablesState: {
        this.placeables = decodePlaceablesState(data);
        break;
      }
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({
          kind: ev.kind,
          actorId: ev.actorId,
          targetId: ev.targetId,
          text: ev.text,
          param1: ev.param1,
          param2: ev.param2,
        });
        break;
      }
      default:
        break;
    }
  }

  startLoop(): void {
    if (this.inputTimer) return;
    this.inputTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      const pos = this.authority?.pos ?? { x: 0, y: 0, z: 0 };
      let yaw = this.look.yaw ?? this.authority?.yaw ?? 0;
      const pitch = this.look.pitch ?? 0;
      let moveZ = 0;
      let buttons = 0;
      if (this.target) {
        const dx = this.target.x - pos.x;
        const dz = this.target.z - pos.z;
        const dist = Math.hypot(dx, dz);
        const now = Date.now();
        if (dist > 1.1) {
          if (now - this.lastMoveAt > 600) {
            const progressed = Math.hypot(pos.x - this.lastMoveX, pos.z - this.lastMoveZ);
            if (this.lastMoveAt > 0 && progressed < 0.35 && now >= this.avoidUntil) {
              this.avoidUntil = now + 700;
              this.avoidSign = -this.avoidSign;
            }
            this.lastMoveX = pos.x;
            this.lastMoveZ = pos.z;
            this.lastMoveAt = now;
          }
          yaw = Math.atan2(-dx, -dz);
          if (now < this.avoidUntil) yaw += (this.avoidSign * Math.PI) / 2;
          moveZ = -1;
          buttons |= Button.Sprint;
        } else {
          this.lastMoveAt = 0;
          this.avoidUntil = 0;
        }
      }
      this.seq += 1;
      ws.send(
        copyBytes(
          encodeInput({
            seq: this.seq,
            clientTick: this.seq * 2,
            moveX: 0,
            moveZ,
            yaw,
            pitch,
            buttons,
          }),
        ),
      );
    }, 20);
  }

  setTarget(target: { x: number; z: number } | null): void {
    this.target = target;
  }

  setLook(yaw: number, pitch: number): void {
    this.look = { yaw, pitch };
  }

  aimAt(x: number, z: number, y: number): void {
    const pos = this.authority?.pos;
    if (!pos) return;
    const yaw = Math.atan2(-(x - pos.x), -(z - pos.z));
    const dist = Math.max(0.5, Math.hypot(x - pos.x, z - pos.z));
    const pitch = Math.atan2(y - (pos.y + 1.4), dist);
    this.setLook(yaw, pitch);
  }

  distanceTo(x: number, z: number): number {
    const pos = this.authority?.pos;
    if (!pos) return Number.POSITIVE_INFINITY;
    return Math.hypot(x - pos.x, z - pos.z);
  }

  sendSpecial(cmd: Parameters<typeof encodeSpecialCommand>[0]): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodeSpecialCommand(cmd)));
  }

  sendPlace(kind: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodePlaceablesCommand({ action: PlaceableAction.Place, kind, targetId: 0 })));
  }

  hasEvent(kind: number, pred?: (ev: { text: string; actorId: number; param1: number }) => boolean): boolean {
    return this.events.some((ev) => ev.kind === kind && (!pred || pred(ev)));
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

interface BrowserDebug {
  playerId: number;
  displayedPos: { x: number; y: number; z: number } | null;
  authoritativePos?: { x: number; y: number; z: number } | null;
  loadout: { classId: string; gadget: string; applied: boolean } | null;
  special: SpecialState | null;
  specialNotice: string | null;
}

async function browserDebug(page: Page): Promise<BrowserDebug | null> {
  return page.evaluate(() => {
    const dbg = (
      window as unknown as { __netDebug?: { getDebug: () => BrowserDebug } }
    ).__netDebug?.getDebug();
    return dbg ?? null;
  });
}

async function destructionSummary(
  page: Page,
): Promise<{ destroyed: number; rubbleBoxes: number } | null> {
  return page.evaluate(() => {
    const w = (
      window as unknown as {
        __worldDebug?: { getDestruction?: () => { destroyed: number; rubbleBoxes: number } };
      }
    ).__worldDebug;
    const d = w?.getDestruction?.();
    return d ? { destroyed: d.destroyed, rubbleBoxes: d.rubbleBoxes } : null;
  });
}

test.describe('T25 assault/support special equipment browser + headless E2E', () => {
  test('riot shield HUD → sledge prefab break → grapple pull → ammo kit → large Hesco', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `spc_${suffix}`;
    const nickname = `Spc_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const clients: HeadlessSpecialClient[] = [];
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      await page.addInitScript(() => {
        window.requestAnimationFrame = () => 0;
      });
      await page.goto('/?quality=low');
      await page.addStyleTag({
        content: '[data-testid="world-debug"]{display:none !important;}',
      });
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      // Browser joins as Assault with Riot Shield and verifies HUD toggle.
      await page.getByTestId('loadout-class-assault').click();
      await page.getByTestId('loadout-gadget').selectOption('riot_shield');
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect
        .poll(async () => (await browserDebug(page))?.playerId ?? 0, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await expect
        .poll(async () => (await browserDebug(page))?.loadout?.gadget ?? '', { timeout: 5_000 })
        .toBe('riot_shield');
      // #158：紧凑视口默认折叠左侧面板，按玩家路径点击「展开面板」后再验证兵种 HUD。
      await page.getByTestId('hud-panels-toggle').click();
      await expect(page.getByTestId('special-hud')).toBeVisible();
      await page.getByTestId('special-btn-shield').click();
      await expect
        .poll(async () => (await browserDebug(page))?.special?.shieldActive ?? false, { timeout: 5_000 })
        .toBe(true);
      await expect
        .poll(async () => (await browserDebug(page))?.specialNotice ?? '', { timeout: 5_000 })
        .toContain('防暴盾');
      // Wait for switch cooldown and hide it again while headless clients join.
      await expect
        .poll(async () => (await browserDebug(page))?.special?.shieldCooldown ?? 9, { timeout: 5_000 })
        .toBeLessThan(0.05);
      await page.getByTestId('special-btn-shield').click();
      await expect
        .poll(async () => (await browserDebug(page))?.special?.shieldActive ?? true, { timeout: 5_000 })
        .toBe(false);

      const initialDestruction = await destructionSummary(page);
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const joinClient = async (loadout: HeadlessLoadout) => {
        const c = new HeadlessSpecialClient(wsURL, accessToken, '', loadout);
        clients.push(c);
        await c.connect();
        c.startLoop();
        await expect.poll(() => c.playerId, { timeout: 5_000 }).toBeGreaterThan(0);
        return c;
      };

      // 1) Sledge Hammer: break destructible crate-1 prefab part.
      const sledge = await joinClient({
        classId: 'assault',
        gadget: 'sledge_hammer',
        primary: 'm4a1',
        secondary: 'm9',
        armor: 'heavy',
      });
      sledge.setTarget({ x: -60, z: -43.2 });
      await expect
        .poll(() => sledge.distanceTo(-60, -43.2), { timeout: 120_000, intervals: [200] })
        .toBeLessThan(1.2);
      sledge.setTarget(null);
      sledge.aimAt(-60, -40, 0.75);
      await page.waitForTimeout(250);
      sledge.aimAt(-60, -40, 0.75);
      await page.waitForTimeout(150);
      sledge.sendSpecial({ action: SpecialAction.MeleeSwing, variant: 'sledge_hammer', active: false, targetId: 0 });
      await expect
        .poll(() => sledge.hasEvent(EventKind.MeleeSwing), { timeout: 5_000, intervals: [100] })
        .toBe(true);
      await expect
        .poll(() => sledge.hasEvent(EventKind.PartDestroyed, (ev) => ev.actorId === sledge.playerId), {
          timeout: 5_000,
          intervals: [100],
        })
        .toBe(true);
      await expect
        .poll(async () => (await destructionSummary(page))?.destroyed ?? 0, { timeout: 5_000 })
        .toBeGreaterThan(initialDestruction!.destroyed);

      // 2) Grappling Hook: attach to nearby wall/terrain and pull player.
      const grapple = await joinClient({
        classId: 'assault',
        gadget: 'grappling_hook',
        primary: 'm4a1',
        secondary: 'm9',
        armor: 'heavy',
      });
      // Aim slightly down-forward at terrain ~9m away (authoritative raycast).
      grapple.setLook(0, -0.15);
      await page.waitForTimeout(250);
      grapple.setLook(0, -0.15);
      await page.waitForTimeout(150);
      const grappleStart = { ...(grapple.authority?.pos ?? { x: 0, y: 0, z: 0 }) };
      grapple.sendSpecial({ action: SpecialAction.GrappleFire, variant: '', active: false, targetId: 0 });
      await expect
        .poll(() => grapple.hasEvent(EventKind.GrappleFired, (ev) => ev.param1 === 1), {
          timeout: 5_000,
          intervals: [100],
        })
        .toBe(true);
      await expect
        .poll(
          () => {
            const pos = grapple.authority?.pos;
            if (!pos) return 0;
            return Math.hypot(pos.x - grappleStart.x, pos.z - grappleStart.z);
          },
          { timeout: 6_000, intervals: [100] },
        )
        .toBeGreaterThan(0.8);

      // 3) Heavy Ammo Kit: Support places kit and sees replicated state.
      const ammo = await joinClient({
        classId: 'support',
        gadget: 'heavy_ammo_kit',
        primary: 'm249',
        secondary: 'm9',
        armor: 'heavy',
      });
      ammo.sendSpecial({ action: SpecialAction.AmmoKitPlace, variant: 'heavy_ammo_kit', active: false, targetId: 0 });
      await expect
        .poll(() => ammo.hasEvent(EventKind.AmmoKitPlaced, (ev) => ev.text === 'heavy_ammo_kit'), {
          timeout: 5_000,
          intervals: [100],
        })
        .toBe(true);
      await expect
        .poll(() => ammo.special?.ammoKits.some((k) => k.kind === 'heavy_ammo_kit') ?? false, {
          timeout: 5_000,
          intervals: [100],
        })
        .toBe(true);

      // 4) Large Hesco Wall: Support places fortification through T24 system.
      const hesco = await joinClient({
        classId: 'support',
        gadget: 'large_hesco_wall',
        primary: 'm249',
        secondary: 'm9',
        armor: 'heavy',
      });
      hesco.setTarget({ x: -45, z: -45 });
      await expect
        .poll(() => hesco.distanceTo(-45, -45), { timeout: 120_000, intervals: [200] })
        .toBeLessThan(1.4);
      hesco.setTarget(null);
      await page.waitForTimeout(150);
      hesco.sendPlace('large_hesco_wall');
      await expect
        .poll(() => hesco.hasEvent(EventKind.PlaceablePlaced, (ev) => ev.text === 'large_hesco_wall'), {
          timeout: 5_000,
          intervals: [100],
        })
        .toBe(true);
      await expect
        .poll(
          () =>
            hesco.placeables?.placeables.some(
              (p) => p.kind === 'large_hesco_wall' && p.ownerId === hesco.playerId,
            ) ?? false,
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true);
    } finally {
      for (const c of clients) c.close();
      await api.dispose();
    }
  });
});
