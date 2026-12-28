import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  SEAT_AUTO,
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

/** Raw Node WebSocket headless client exercising T30 vehicle protocol frames. */
class HeadlessVehicleClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  vehicles: VehiclesState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string; param1: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private target: { x: number; z: number } | null = null;
  private driveInput = false;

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
              clientVersion: 'e2e-vehicles',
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
    if (this.inputTimer) return;
    this.inputTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return;
      const pos = this.authority?.pos ?? { x: 0, y: 0, z: 0 };
      let yaw = this.authority?.yaw ?? 0;
      let moveZ = 0;
      let buttons = 0;
      const riding = this.mySeat() !== null;
      if (riding) {
        if (this.driveInput) {
          moveZ = -1;
          buttons |= Button.Sprint;
        }
      } else if (this.target) {
        const dx = this.target.x - pos.x;
        const dz = this.target.z - pos.z;
        if (Math.hypot(dx, dz) > 2.5) {
          yaw = Math.atan2(-dx, -dz);
          moveZ = -1;
          buttons |= Button.Sprint;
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
            pitch: 0,
            buttons,
          }),
        ),
      );
    }, 50);
  }

  setTarget(target: { x: number; z: number } | null): void {
    this.target = target;
  }

  setDrive(drive: boolean): void {
    this.driveInput = drive;
  }

  mySeat(): { vehicleId: number; seat: number; type: string; speed: number } | null {
    if (!this.vehicles) return null;
    for (const v of this.vehicles.vehicles) {
      for (const s of v.seats) {
        if (s.playerId === this.playerId && this.playerId > 0) {
          return { vehicleId: v.id, seat: s.seat, type: v.type, speed: v.speed };
        }
      }
    }
    return null;
  }

  sendVehicleCommand(action: number, vehicleId: number, seat: number): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodeVehicleCommand({ action, vehicleId, seat })));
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
      posZ: number;
      alive: boolean;
      speed: number;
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

test.describe('T30 vehicles browser + headless E2E', () => {
  test('login → join → find truck → enter/drive/switch seat/exit with headless passenger sync', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `veh_${suffix}`;
    const nickname = `Veh_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    let headless: HeadlessVehicleClient | null = null;
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      // Browser login and join room (reliable WS path through Caddy -> game).
      await page.goto('/?quality=low');
      await page.addStyleTag({ content: '[data-testid="world-debug"]{display:none !important;}' });
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });

      // Wait for map vehicleSpawns-driven truck state to reach the client.
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          return dbg?.vehicles?.vehicles.some((v) => v.type === 'truck' && v.alive) ?? false;
        }, { timeout: 15_000 })
        .toBe(true);
      const initial = await browserDebug(page);
      expect(initial).not.toBeNull();
      expect(initial!.vehicles!.vehicles.filter((v) => v.type === 'truck')).toHaveLength(2);
      const playerId = initial!.playerId;
      expect(playerId).toBeGreaterThan(0);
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

      // Pick the alive truck closest to the local spawn (team spawn side).
      const myTruck = initial!.vehicles!.vehicles
        .filter((v) => v.type === 'truck' && v.alive)
        .map((v) => ({
          ...v,
          dist: Math.hypot(
            v.posX - (initial!.displayedPos?.x ?? 0),
            v.posZ - (initial!.displayedPos?.z ?? 0),
          ),
        }))
        .sort((a, b) => a.dist - b.dist)[0];
      expect(myTruck).toBeTruthy();

      // Walk to the truck with normal client inputs until the interaction
      // prompt appears (no teleport/cheats: real movement + collision). The
      // autopilot timer runs inside the page so Playwright IPC does not slow
      // movement on software-GL headless Chromium.
      await page.evaluate(({ targetX, targetZ, truckId, sprintButton }) => {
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
          if (
            dbg.localVehicle ||
            (dbg.nearVehicle && dbg.nearVehicle.vehicleId === truckId)
          ) {
            win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
            return;
          }
          const dx = targetX - dbg.displayedPos.x;
          const dz = targetZ - dbg.displayedPos.z;
          win.__netDebug?.setVirtualInput({
            moveX: 0,
            moveZ: -1,
            yaw: Math.atan2(-dx, -dz),
            pitch: 0,
            buttons: sprintButton,
          });
        }, 80);
      }, { targetX: myTruck.posX, targetZ: myTruck.posZ, truckId: myTruck.id, sprintButton: Button.Sprint });
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          return Boolean(
            dbg?.localVehicle ||
              (dbg?.nearVehicle && dbg.nearVehicle.vehicleId === myTruck.id),
          );
        }, { timeout: 120_000, intervals: [250] })
        .toBe(true);
      await page.evaluate(() => {
        const win = window as unknown as { __walkTimer?: ReturnType<typeof setInterval> };
        if (win.__walkTimer) clearInterval(win.__walkTimer);
        win.__walkTimer = undefined;
      });
      await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });

      // Prompt visible; press E (keyboard) to enter the nearest truck.
      await expect(page.getByTestId('vehicle-prompt')).toBeVisible();
      await page.keyboard.press('KeyE');
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle?.vehicleId ?? 0, {
          timeout: 5_000,
        })
        .toBe(myTruck.id);
      await expect(page.getByTestId('vehicle-riding')).toBeVisible();
      let dbg = await browserDebug(page);
      expect(dbg!.localVehicle!.seat).toBe(0);
      expect(dbg!.localVehicle!.driver).toBe(true);
      await expect(page.getByTestId('vehicle-status')).toContainText('驾驶');
      await expect(page.getByTestId('vehicle-status')).toContainText('座位 1/6');

      // Headless client joins the same room over WS and drives the other truck.
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      headless = new HeadlessVehicleClient(wsURL, accessToken, roomId);
      await headless.connect();
      headless.startLoop();
      await expect
        .poll(() => headless!.playerId, { timeout: 5_000 })
        .toBeGreaterThan(0);
      await expect
        .poll(
          () => headless!.vehicles?.vehicles.some((v) => v.type === 'truck' && v.alive) ?? false,
          { timeout: 5_000 },
        )
        .toBe(true);
      const otherTruck = headless!.vehicles!.vehicles
        .filter((v) => v.type === 'truck' && v.alive && v.id !== myTruck.id)
        .sort((a, b) => {
          const pa = headless!.authority?.pos ?? { x: 0, z: 0 };
          const da = Math.hypot(a.posX - pa.x, a.posZ - pa.z);
          const db = Math.hypot(b.posX - pa.x, b.posZ - pa.z);
          return da - db;
        })[0];
      expect(otherTruck).toBeTruthy();
      headless!.setTarget({ x: otherTruck.posX, z: otherTruck.posZ });
      await expect
        .poll(
          () => {
            const pos = headless!.authority?.pos;
            if (!pos) return false;
            return Math.hypot(otherTruck.posX - pos.x, otherTruck.posZ - pos.z) < 5;
          },
          { timeout: 45_000, intervals: [150] },
        )
        .toBe(true);
      headless!.setTarget(null);
      headless!.sendVehicleCommand(VehicleAction.Enter, otherTruck.id, SEAT_AUTO);
      await expect
        .poll(() => headless!.mySeat()?.vehicleId ?? 0, { timeout: 5_000 })
        .toBe(otherTruck.id);
      expect(headless!.mySeat()!.seat).toBe(0);
      expect(headless!.mySeat()!.type).toBe('truck');

      // Browser drives its truck (authoritative physics via input).
      const beforeDrive = await browserDebug(page);
      await setVirtualInput(page, { moveX: 0, moveZ: -1, yaw: 0, pitch: 0, buttons: 0 });
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle?.speed ?? 0, {
          timeout: 8_000,
          intervals: [100],
        })
        .toBeGreaterThan(3);
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === myTruck.id);
          return v ? Math.hypot(v.posX - beforeDrive!.vehicles!.vehicles.find((x) => x.id === myTruck.id)!.posX, v.posZ - beforeDrive!.vehicles!.vehicles.find((x) => x.id === myTruck.id)!.posZ) : 0;
        }, { timeout: 8_000 })
        .toBeGreaterThan(1);
      await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });

      // Switch seat via HUD button, then cycle with Q key.
      await page.getByTestId('vehicle-seat-1').click();
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle?.seat ?? -1, { timeout: 5_000 })
        .toBe(1);
      dbg = await browserDebug(page);
      expect(dbg!.localVehicle!.driver).toBe(false);
      await expect(page.getByTestId('vehicle-status')).toContainText('乘客');
      await page.keyboard.press('KeyQ');
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle?.seat ?? -1, { timeout: 5_000 })
        .toBe(2);

      // Headless drives its truck and switches seat; browser observes sync.
      headless!.setDrive(true);
      await expect
        .poll(() => headless!.mySeat()?.speed ?? 0, { timeout: 8_000, intervals: [100] })
        .toBeGreaterThan(2);
      headless!.setDrive(false);
      headless!.sendVehicleCommand(VehicleAction.SwitchSeat, otherTruck.id, 2);
      await expect
        .poll(() => headless!.mySeat()?.seat ?? -1, { timeout: 5_000 })
        .toBe(2);
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === otherTruck.id);
          return v?.seats.some((s) => s.seat === 2 && s.playerId === headless!.playerId) ?? false;
        }, { timeout: 5_000 })
        .toBe(true);
      await expect
        .poll(
          () => headless!.events.some((ev) => ev.kind === EventKind.VehicleSeatChanged),
          { timeout: 5_000 },
        )
        .toBe(true);

      // Headless exits; browser observes seat cleared.
      headless!.sendVehicleCommand(VehicleAction.Exit, otherTruck.id, 0);
      await expect
        .poll(() => headless!.mySeat(), { timeout: 5_000 })
        .toBeNull();
      await expect
        .poll(async () => {
          const d = await browserDebug(page);
          const v = d?.vehicles?.vehicles.find((x) => x.id === otherTruck.id);
          return v?.seats.length ?? 1;
        }, { timeout: 5_000 })
        .toBe(0);

      // Browser leaves the truck via E key; player returns to on-foot pose.
      await page.keyboard.press('KeyE');
      await expect
        .poll(async () => (await browserDebug(page))?.localVehicle ?? null, { timeout: 5_000 })
        .toBeNull();
      await expect(page.getByTestId('vehicle-riding')).toHaveCount(0);
      dbg = await browserDebug(page);
      expect(dbg!.displayedPos).not.toBeNull();

      // Session stays connected after a rejected vehicle command (audited).
      await page.evaluate(() => {
        (
          window as unknown as {
            __netDebug?: { session: { requestVehicleExit: () => boolean } };
          }
        ).__netDebug?.session.requestVehicleExit();
      });
      await expect
        .poll(async () => (await browserDebug(page))?.vehicleNotice ?? '', { timeout: 5_000 })
        .toContain('拒绝');
      await expect(page.getByTestId('net-status')).toHaveText('connected');
    } finally {
      headless?.close();
      await api.dispose();
    }
  });
});
