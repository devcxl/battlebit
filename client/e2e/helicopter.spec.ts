import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  VehicleAction,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodeVehiclesState,
  encodeHandshake,
  encodeInput,
  encodeVehicleCommand,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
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

/** Minimal raw WebSocket headless client for the helicopter E2E scenario. */
class HeliHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  vehicles: VehiclesState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string; param1: number }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private walkTarget: { x: number; z: number; radius: number } | null = null;
  private manual = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 };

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
      const timeout = setTimeout(() => reject(new Error('headless handshake timeout')), 8000);
      ws.onopen = () => {
        ws.send(
          copyBytes(
            encodeHandshake({
              version: PROTOCOL_VERSION,
              accessToken: this.token,
              clientVersion: 'e2e-helicopter',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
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
      case MessageType.AuthorityState: {
        this.authority = decodeAuthorityState(data);
        this.playerId = this.authority.playerId;
        break;
      }
      case MessageType.VehiclesState: {
        this.vehicles = decodeVehiclesState(data);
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
      if (this.walkTarget) {
        const pos = this.authority?.pos;
        if (pos) {
          const dx = this.walkTarget.x - pos.x;
          const dz = this.walkTarget.z - pos.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= this.walkTarget.radius) {
            this.walkTarget = null;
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
    }, 50);
  }

  walkTo(x: number, z: number, radius = 3.2): void {
    this.walkTarget = { x, z, radius };
  }

  stopWalking(): void {
    this.walkTarget = null;
    this.manual = { ...this.manual, moveX: 0, moveZ: 0, buttons: 0 };
  }

  setInput(partial: Partial<typeof this.manual>): void {
    this.manual = { ...this.manual, ...partial };
  }

  sendVehicleCommand(action: number, vehicleId: number, seat: number): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodeVehicleCommand({ action, vehicleId, seat })));
  }

  mySeat(): { vehicleId: number; seat: number; type: string } | null {
    if (!this.vehicles) return null;
    for (const v of this.vehicles.vehicles) {
      for (const s of v.seats) {
        if (s.playerId === this.playerId && this.playerId > 0) {
          return { vehicleId: v.id, seat: s.seat, type: v.type };
        }
      }
    }
    return null;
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
    verticalSpeed: number;
    y: number;
    health: number;
    maxHealth: number;
    driver: boolean;
    weapons: Array<{ seat: number; slot: string; ammo: number; reserve: number; heat: number }>;
    occupants: Array<{ seat: number; playerId: number }>;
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
      verticalSpeed: number;
      speed: number;
      alive: boolean;
      weapons: Array<{ seat: number; slot: string; ammo: number; reserve: number; heat: number }>;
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

test.describe('T32 helicopter browser + headless E2E', () => {
  test('takeoff → gunner load → M134 fire → landing with smooth interpolation', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `heli_${suffix}`;
    const nickname = `Heli_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    let strayRed: HeliHeadlessClient | null = null;
    let gunner: HeliHeadlessClient | null = null;
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      // Browser joins first (blue team).
      await page.goto('/?quality=low');
      await page.addStyleTag({ content: '[data-testid="world-debug"]{display:none !important;}' });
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
          return dbg?.vehicles?.vehicles.some((v) => v.type === 'helicopter' && v.alive) ?? false;
        }, { timeout: 15_000 })
        .toBe(true);
      const initial = await browserDebug(page);
      expect(initial).not.toBeNull();
      const helis = initial!.vehicles!.vehicles.filter((v) => v.type === 'helicopter' && v.alive);
      expect(helis.length).toBeGreaterThanOrEqual(2);
      const myHeli = helis.sort((a, b) => {
        const pa = initial!.displayedPos ?? { x: 0, z: 0 };
        return (
          Math.hypot(a.posX - pa.x, a.posZ - pa.z) - Math.hypot(b.posX - pa.x, b.posZ - pa.z)
        );
      })[0];
      const groundY = myHeli.posY;
      const serversRes = await api.get('/api/servers', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      expect(serversRes.status()).toBe(200);
      const servers = (await serversRes.json()).servers as Array<{
        id: string;
        map: string;
        players: number;
      }>;
      const assignedRoom =
        servers.find((s) => s.players >= 1 && s.map === 'training-400m') ??
        servers.find((s) => s.map === 'training-400m') ??
        servers[0];
      const roomId = assignedRoom.id;
      expect(roomId).toContain('room');

      // Browser walks to the helicopter and boards seat 0 (pilot).
      await page.evaluate(({ targetX, targetZ, radius, heliId, sprintButton }) => {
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
          if (dbg.localVehicle || (dbg.nearVehicle && dbg.nearVehicle.vehicleId === heliId)) {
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
            buttons: sprintButton,
          });
        }, 80);
      }, { targetX: myHeli.posX, targetZ: myHeli.posZ, radius: 3.2, heliId: myHeli.id, sprintButton: Button.Sprint });
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          return Boolean(
            dbg?.localVehicle?.vehicleId === myHeli.id ||
              (dbg?.nearVehicle && dbg.nearVehicle.vehicleId === myHeli.id),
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
      expect(dbg!.localVehicle!.type).toBe('helicopter');
      expect(dbg!.localVehicle!.seatCount).toBe(8);
      await expect(page.getByTestId('vehicle-status')).toContainText('座位 1/8');
      await expect(page.getByTestId('vehicle-seat-7')).toBeVisible();

      // Two headless clients join the same room: one stays as red filler so the
      // gunner is blue (joins third) and spawns near the blue helicopter.
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      strayRed = new HeliHeadlessClient(wsURL, accessToken, roomId);
      await strayRed.connect();
      strayRed.startLoop();
      await expect.poll(() => strayRed!.playerId, { timeout: 5_000 }).toBeGreaterThan(0);

      gunner = new HeliHeadlessClient(wsURL, accessToken, roomId);
      await gunner.connect();
      gunner.startLoop();
      await expect.poll(() => gunner!.playerId, { timeout: 5_000 }).toBeGreaterThan(0);
      await expect
        .poll(
          () => gunner!.vehicles?.vehicles.some((v) => v.id === myHeli.id && v.alive) ?? false,
          { timeout: 5_000 },
        )
        .toBe(true);
      gunner.walkTo(myHeli.posX, myHeli.posZ, 3.2);
      await expect
        .poll(() => {
          const pos = gunner!.authority?.pos;
          if (!pos) return false;
          return Math.hypot(myHeli.posX - pos.x, myHeli.posZ - pos.z) < 4.5;
        }, { timeout: 60_000, intervals: [150] })
        .toBe(true);
      gunner.stopWalking();
      gunner.sendVehicleCommand(VehicleAction.Enter, myHeli.id, 2);
      await expect
        .poll(() => gunner!.mySeat()?.vehicleId ?? 0, { timeout: 5_000 })
        .toBe(myHeli.id);
      expect(gunner.mySeat()!.seat).toBe(2);
      expect(gunner.mySeat()!.type).toBe('helicopter');

      // Record authoritative vertical samples from the browser to verify the
      // 10Hz VehiclesState stream stays continuous (no teleport).
      await page.evaluate((heliId) => {
        const win = window as unknown as {
          __heliSamples?: Array<{ t: number; y: number }>;
          __heliSampler?: ReturnType<typeof setInterval>;
        };
        win.__heliSamples = [];
        if (win.__heliSampler) clearInterval(win.__heliSampler);
        win.__heliSampler = setInterval(() => {
          const dbg = (
            window as unknown as {
              __netDebug?: { getDebug: () => BrowserDebug };
            }
          ).__netDebug?.getDebug();
          const v = dbg?.vehicles?.vehicles.find((x) => x.id === heliId);
          if (v) win.__heliSamples?.push({ t: performance.now(), y: v.posY });
        }, 100);
      }, myHeli.id);

      // Pilot takes off (Space -> ButtonJump) using the real virtual input path.
      await setVirtualInput(page, { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Jump });
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === myHeli.id);
          return v ? v.posY - groundY : 0;
        }, { timeout: 15_000, intervals: [100] })
        .toBeGreaterThan(4);
      await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });

      // Door gunner aims out the left door and fires M134 via held input.
      gunner.setInput({ yaw: Math.PI / 2, pitch: 0.1, buttons: Button.Fire });
      await expect
        .poll(() => {
          const v = gunner!.vehicles?.vehicles.find((x) => x.id === myHeli.id);
          return v?.weapons.find((w) => w.slot === 'm134_left')?.ammo ?? 400;
        }, { timeout: 8_000, intervals: [100] })
        .toBeLessThan(400);
      await expect
        .poll(
          () => gunner!.events.some((ev) => ev.kind === EventKind.VehicleGunFired && ev.targetId === myHeli.id),
          { timeout: 5_000 },
        )
        .toBe(true);
      gunner.setInput({ buttons: 0 });
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === myHeli.id);
          return v?.weapons.find((w) => w.slot === 'm134_left')?.ammo ?? 400;
        }, { timeout: 5_000, intervals: [100] })
        .toBeLessThan(400);

      // Pilot lands (C -> ButtonCrouch) until grounded and vertical speed is 0.
      await setVirtualInput(page, { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Crouch });
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === myHeli.id);
          if (!v) return false;
          return v.posY <= groundY + 0.01 && Math.abs(v.verticalSpeed) < 1e-6;
        }, { timeout: 20_000, intervals: [100] })
        .toBe(true);
      await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });

      // Verify continuity of the recorded vertical samples.
      const samples = await page.evaluate(() => {
        const win = window as unknown as {
          __heliSamples?: Array<{ t: number; y: number }>;
          __heliSampler?: ReturnType<typeof setInterval>;
        };
        if (win.__heliSampler) clearInterval(win.__heliSampler);
        win.__heliSampler = undefined;
        return win.__heliSamples ?? [];
      });
      expect(samples.length).toBeGreaterThan(10);
      let maxStep = 0;
      let maxY = -Infinity;
      let minY = Infinity;
      for (let i = 1; i < samples.length; i += 1) {
        const dy = Math.abs(samples[i].y - samples[i - 1].y);
        if (dy > maxStep) maxStep = dy;
        if (samples[i].y > maxY) maxY = samples[i].y;
        if (samples[i].y < minY) minY = samples[i].y;
      }
      expect(maxY - minY).toBeGreaterThan(4);
      // At 6 m/s max climb over >=100ms polling, smooth state deltas stay well
      // below 2.5m; a teleport/desync would spike far above this bound.
      expect(maxStep).toBeLessThan(2.5);

      // Both occupants exit after landing; seats clear and sessions persist.
      gunner.sendVehicleCommand(VehicleAction.Exit, myHeli.id, 0);
      await expect.poll(() => gunner!.mySeat(), { timeout: 5_000 }).toBeNull();
      await page.keyboard.press('KeyE');
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle ?? null, { timeout: 5_000 })
        .toBeNull();
      await expect(page.getByTestId('net-status')).toHaveText('connected');
    } finally {
      gunner?.close();
      strayRed?.close();
      await api.dispose();
    }
  });
});
