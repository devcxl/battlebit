import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  PlaceableAction,
  VehicleAction,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodePlaceablesState,
  decodeVehiclesState,
  encodeHandshake,
  encodeInput,
  encodePlaceablesCommand,
  encodeVehicleCommand,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
  type PlaceablesState,
  type VehiclesState,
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

/** Minimal raw WebSocket headless engineer for the APC anti-vehicle E2E loop. */
class ApcHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  vehicles: VehiclesState | null = null;
  placeables: PlaceablesState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string; param1: number; value: number }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private target: { x: number; z: number; radius: number } | null = null;
  manual = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 };

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly roomId: string,
  ) {}

  connect(): Promise<HandshakeAck> {
    return new Promise<HandshakeAck>((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const timeout = setTimeout(() => reject(new Error('headless handshake timeout')), 8000);
      ws.onopen = () => {
        ws.send(
          copyBytes(
            encodeHandshake({
              version: PROTOCOL_VERSION,
              accessToken: this.token,
              clientVersion: 'e2e-apc',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
              classId: 'engineer',
            }),
          ),
        );
      };
      ws.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('headless websocket error'));
      };
      ws.onclose = () => {
        clearTimeout(timeout);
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
            clearTimeout(timeout);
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
      case MessageType.VehiclesState:
        this.vehicles = decodeVehiclesState(data);
        break;
      case MessageType.PlaceablesState:
        this.placeables = decodePlaceablesState(data);
        break;
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({
          kind: ev.kind,
          actorId: ev.actorId,
          targetId: ev.targetId,
          text: ev.text,
          param1: ev.param1,
          value: ev.value,
        });
        break;
      }
      default:
        break;
    }
  }

  startLoop(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      let { moveX, moveZ, yaw, pitch, buttons } = this.manual;
      if (this.target) {
        const pos = this.authority?.pos;
        if (pos) {
          const dx = this.target.x - pos.x;
          const dz = this.target.z - pos.z;
          if (Math.hypot(dx, dz) <= this.target.radius) {
            this.target = null;
            moveX = 0;
            moveZ = 0;
            buttons = 0;
          } else {
            yaw = Math.atan2(-dx, -dz);
            moveZ = -1;
            moveX = 0;
            pitch = 0;
            buttons = Button.Sprint;
          }
        }
      }
      this.seq += 1;
      ws.send(
        copyBytes(
          encodeInput({
            seq: this.seq,
            clientTick: this.seq * 2,
            moveX,
            moveZ,
            yaw,
            pitch,
            buttons,
          }),
        ),
      );
    }, 40);
  }

  walkTo(x: number, z: number, radius = 2.2): void {
    this.target = { x, z, radius };
  }

  stopWalking(): void {
    this.target = null;
    this.manual = { ...this.manual, moveX: 0, moveZ: 0, buttons: 0 };
  }

  setManual(partial: Partial<ApcHeadlessClient['manual']>): void {
    this.manual = { ...this.manual, ...partial };
  }

  sendPlace(kind: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodePlaceablesCommand({ action: PlaceableAction.Place, kind, targetId: 0 })));
  }

  sendDetonate(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodePlaceablesCommand({ action: PlaceableAction.Detonate, kind: '', targetId: 0 })));
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // ignore cleanup
    }
    this.ws = null;
  }
}

interface BrowserDebug {
  playerId: number;
  roomId: string;
  displayedPos: { x: number; y: number; z: number } | null;
  localVehicle: {
    vehicleId: number;
    type: string;
    seat: number;
    seatCount: number;
    speed: number;
    health: number;
    maxHealth: number;
    driver: boolean;
    weapons: Array<{
      seat: number;
      slot: string;
      ammo: number;
      reserve: number;
      heat: number;
      overheated: boolean;
      reloading: boolean;
      cooldown?: number;
      aimYaw?: number;
      aimPitch?: number;
    }>;
  } | null;
  nearVehicle: { vehicleId: number; type: string; distance: number } | null;
  vehicleNotice: string | null;
  vehicles: {
    tick: number;
    vehicles: Array<{
      id: number;
      type: string;
      team: number;
      posX: number;
      posY: number;
      posZ: number;
      yaw: number;
      speed: number;
      health: number;
      maxHealth: number;
      alive: boolean;
      weapons: Array<{ seat: number; slot: string; ammo: number; reserve: number; cooldown?: number }>;
      seats: Array<{ seat: number; playerId: number }>;
    }>;
  } | null;
}

async function browserDebug(page: Page): Promise<BrowserDebug | null> {
  return page.evaluate(() => {
    const dbg = (
      window as unknown as {
        __netDebug?: { getDebug: () => BrowserDebug };
      }
    ).__netDebug?.getDebug();
    return dbg ?? null;
  });
}

async function setVirtualInput(
  page: Page,
  input: { moveX?: number; moveZ?: number; yaw?: number; pitch?: number; buttons?: number },
): Promise<void> {
  await page.evaluate((value) => {
    (
      window as unknown as {
        __netDebug?: { setVirtualInput: (v: typeof value) => void };
      }
    ).__netDebug?.setVirtualInput(value);
  }, input);
}

test.describe('T31 APC 25mm + anti-vehicle loop browser + headless E2E', () => {
  test('drive → 25mm fire → mine/C4 destroy APC', async ({ page }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `apc_${suffix}`;
    const nickname = `Apc_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    let engineer: ApcHeadlessClient | null = null;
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
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          return dbg?.vehicles?.vehicles.some((v) => v.type === 'apc' && v.alive) ?? false;
        }, { timeout: 15_000 })
        .toBe(true);
      const initial = await browserDebug(page);
      expect(initial).not.toBeNull();
      const apcs = initial!.vehicles!.vehicles.filter((v) => v.type === 'apc' && v.alive);
      expect(apcs.length).toBeGreaterThanOrEqual(2);
      const myApc = apcs.sort((a, b) => {
        const pa = initial!.displayedPos ?? { x: 0, z: 0 };
        return (
          Math.hypot(a.posX - pa.x, a.posZ - pa.z) - Math.hypot(b.posX - pa.x, b.posZ - pa.z)
        );
      })[0];
      const roomId = initial!.roomId;

      // Browser walks to the blue APC and boards seat 0 (driver + 25mm gunner).
      await page.evaluate(({ targetX, targetZ, radius, apcId }) => {
        const win = window as unknown as {
          __walkTimer?: ReturnType<typeof setInterval>;
          __netDebug?: {
            getDebug: () => BrowserDebug;
            setVirtualInput: (v: {
              moveX?: number;
              moveZ?: number;
              yaw?: number;
              pitch?: number;
              buttons?: number;
            }) => void;
          };
        };
        if (win.__walkTimer) clearInterval(win.__walkTimer);
        win.__walkTimer = setInterval(() => {
          const dbg = win.__netDebug?.getDebug();
          if (!dbg || !dbg.displayedPos) return;
          if (dbg.localVehicle || (dbg.nearVehicle && dbg.nearVehicle.vehicleId === apcId)) {
            win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
            return;
          }
          const dx = targetX - dbg.displayedPos.x;
          const dz = targetZ - dbg.displayedPos.z;
          if (Math.hypot(dx, dz) <= radius) {
            win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
            return;
          }
          win.__netDebug?.setVirtualInput({
            moveX: 0,
            moveZ: -1,
            yaw: Math.atan2(-dx, -dz),
            pitch: 0,
            buttons: 3,
          });
        }, 80);
      }, { targetX: myApc.posX, targetZ: myApc.posZ, radius: 3.2, apcId: myApc.id });
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          return Boolean(
            dbg?.localVehicle?.vehicleId === myApc.id ||
              (dbg?.nearVehicle && dbg.nearVehicle.vehicleId === myApc.id),
          );
        }, { timeout: 120_000, intervals: [250] })
        .toBe(true);
      await page.evaluate(() => {
        const win = window as unknown as { __walkTimer?: ReturnType<typeof setInterval> };
        if (win.__walkTimer) clearInterval(win.__walkTimer);
        win.__walkTimer = undefined;
      });
      await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });
      await expect(page.getByTestId('vehicle-prompt')).toBeVisible();
      await page.keyboard.press('KeyE');
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle?.seat ?? -1, { timeout: 5_000 })
        .toBe(0);
      let dbg = await browserDebug(page);
      expect(dbg!.localVehicle!.type).toBe('apc');
      expect(dbg!.localVehicle!.seatCount).toBe(9);
      await expect(page.getByTestId('vehicle-status')).toContainText('座位 1/9');
      await expect(page.getByTestId('vehicle-seat-8')).toBeVisible();
      await expect(page.getByTestId('vehicle-gun')).toContainText('25mm 自动炮');

      // Drive forward (+Z, APC spawn yaw faces center) out of the base repair
      // zone so resupply does not mask the 25mm ammo consumption.
      await setVirtualInput(page, { moveX: 0, moveZ: -1, yaw: myApc.yaw, pitch: 0, buttons: 0 });
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === myApc.id);
          return v ? v.posZ : 0;
        }, { timeout: 25_000, intervals: [200] })
        .toBeGreaterThan(-125);
      const moved = await browserDebug(page);
      const movedApc = moved!.vehicles!.vehicles.find((v) => v.id === myApc.id)!;
      expect(movedApc.speed).toBeGreaterThan(1);
      // Slow/stop for a stable firing platform.
      await setVirtualInput(page, { moveX: 0, moveZ: 0, yaw: myApc.yaw, pitch: 0, buttons: 0 });
      await page.waitForTimeout(500);
      // Aim the turret downrange/downward and hold fire: server-authoritative
      // 25mm shot consumes ammo and starts fire-rate cooldown.
      await setVirtualInput(page, { moveX: 0, moveZ: 0, yaw: myApc.yaw, pitch: -0.2, buttons: Button.Fire });
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const w = d?.localVehicle?.weapons.find((x) => x.slot === '25mm_autocannon');
          return w ? (w.ammo < 50 ? 1 : 0) : 0;
        }, { timeout: 8_000, intervals: [50] })
        .toBe(1);
      await setVirtualInput(page, { moveX: 0, moveZ: 0, yaw: myApc.yaw, pitch: -0.2, buttons: 0 });
      const afterFire = await browserDebug(page);
      const gun = afterFire!.localVehicle!.weapons.find((w) => w.slot === '25mm_autocannon');
      expect(gun).toBeTruthy();
      expect(gun!.ammo).toBeLessThan(50);

      // Red engineer joins the same room, walks to red APC, places a landmine
      // (triggers on vehicle), then C4 and detonates to destroy the APC.
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      engineer = new ApcHeadlessClient(wsURL, accessToken, roomId);
      await engineer.connect();
      engineer.startLoop();
      await expect.poll(() => engineer!.playerId, { timeout: 5_000 }).toBeGreaterThan(0);
      await expect
        .poll(
          () =>
            engineer!.vehicles?.vehicles.find((v) => v.type === 'apc' && v.team === 2 && v.alive) ?? null,
          { timeout: 8_000 },
        )
        .not.toBeNull();
      const targetApc = engineer!.vehicles!.vehicles.find(
        (v) => v.type === 'apc' && v.team === 2 && v.alive,
      )!;
      engineer.walkTo(targetApc.posX, targetApc.posZ + 2.6, 1.0);
      await expect
        .poll(() => {
          const pos = engineer!.authority?.pos;
          if (!pos) return false;
          return Math.hypot(targetApc.posX - pos.x, targetApc.posZ + 2.6 - pos.z) < 1.4;
        }, { timeout: 60_000, intervals: [150] })
        .toBe(true);
      engineer.stopWalking();
      engineer.setManual({ yaw: 0, pitch: -0.55, moveX: 0, moveZ: 0, buttons: 0 });
      await page.waitForTimeout(250);
      // Landmine placed 1.8m forward of player (~0.8m from APC) triggers next tick.
      engineer.sendPlace('landmine');
      await expect
        .poll(
          () =>
            engineer!.events.some(
              (ev) => ev.kind === EventKind.VehicleDamaged && ev.targetId === targetApc.id,
            ),
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true);
      // Two C4 near the hull then detonate; H-Armor APC destroyed.
      engineer.sendPlace('c4');
      await page.waitForTimeout(650);
      engineer.sendPlace('c4');
      await page.waitForTimeout(650);
      engineer.sendPlace('c4');
      await page.waitForTimeout(650);
      engineer.sendDetonate();
      await expect
        .poll(
          () =>
            engineer!.events.some(
              (ev) => ev.kind === EventKind.VehicleDestroyed && ev.targetId === targetApc.id,
            ),
          { timeout: 8_000, intervals: [150] },
        )
        .toBe(true);
      await expect
        .poll(
          () =>
            engineer!.vehicles?.vehicles.find((v) => v.id === targetApc.id)?.alive ?? true,
          { timeout: 5_000, intervals: [150] },
        )
        .toBe(false);
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === targetApc.id);
          return v ? v.alive : true;
        }, { timeout: 5_000, intervals: [150] })
        .toBe(false);
      await expect(page.getByTestId('vehicle-notice')).toContainText('摧毁');
      dbg = await browserDebug(page);
      expect(dbg?.localVehicle?.type).toBe('apc');
    } finally {
      engineer?.close();
      await api.dispose();
    }
  });
});
