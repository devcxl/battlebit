import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MessageType,
  PROTOCOL_VERSION,
  PlaceableAction,
  PlaceableStateValue,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodePlaceablesState,
  encodeHandshake,
  encodeInput,
  encodePlaceablesCommand,
  messageTypeOf,
  type AuthorityState,
  type HandshakeAck,
  type PlaceablesState,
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

/** Raw Node WebSocket headless client exercising T24 placeables protocol frames. */
class HeadlessPlaceablesClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  placeables: PlaceablesState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; actorId: number; targetId: number; text: string; param1: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private target: { x: number; z: number } | null = null;
  private lastMoveX = 0;
  private lastMoveZ = 0;
  private lastMoveAt = 0;
  private avoidUntil = 0;
  private avoidSign = 1;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly roomId: string,
    private readonly classId: string,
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
              clientVersion: 'e2e-placeables',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
              classId: this.classId,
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
      if (this.target) {
        const dx = this.target.x - pos.x;
        const dz = this.target.z - pos.z;
        const dist = Math.hypot(dx, dz);
        const now = Date.now();
        if (dist > 1.1) {
          // Simple stuck detection: if we barely moved over a window, sidestep
          // perpendicular for ~0.7s to get around buildings/forts.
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
            pitch: 0,
            buttons,
          }),
        ),
      );
    }, 20);
  }

  setTarget(target: { x: number; z: number } | null): void {
    this.target = target;
  }

  distanceTo(x: number, z: number): number {
    const pos = this.authority?.pos;
    if (!pos) return Number.POSITIVE_INFINITY;
    return Math.hypot(x - pos.x, z - pos.z);
  }

  sendPlace(kind: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('headless ws not open');
    ws.send(copyBytes(encodePlaceablesCommand({ action: PlaceableAction.Place, kind, targetId: 0 })));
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

interface BrowserPlaceable {
  id: number;
  kind: string;
  ownerId: number;
  posX: number;
  posY: number;
  posZ: number;
  health: number;
  maxHealth: number;
  state: number;
  repairing: boolean;
}

interface BrowserDebug {
  playerId: number;
  roomId: string;
  nextSeq?: number;
  lastProcessedSeq?: number;
  displayedPos: { x: number; y: number; z: number } | null;
  authoritativePos?: { x: number; y: number; z: number } | null;
  loadout: { classId: string; applied: boolean } | null;
  placeableNotice: string | null;
  placeables: { tick: number; placeables: BrowserPlaceable[] } | null;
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

async function walkTo(page: Page, x: number, z: number, tolerance = 1.2): Promise<void> {
  await page.evaluate(
    ({ targetX, targetZ, sprintButton }) => {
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
      const walkState = {
        lastX: 0,
        lastZ: 0,
        checkedAt: 0,
        avoidUntil: 0,
        sign: 1,
      };
      win.__walkTimer = setInterval(() => {
        const dbg = win.__netDebug?.getDebug();
        if (!dbg || !dbg.displayedPos) return;
        const pos = dbg.displayedPos;
        const dx = targetX - pos.x;
        const dz = targetZ - pos.z;
        const now = Date.now();
        if (Math.hypot(dx, dz) < 0.5) {
          win.__netDebug?.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
          return;
        }
        if (now - walkState.checkedAt > 700) {
          const moved = Math.hypot(pos.x - walkState.lastX, pos.z - walkState.lastZ);
          if (walkState.checkedAt > 0 && moved < 0.35 && now >= walkState.avoidUntil) {
            walkState.avoidUntil = now + 650;
            walkState.sign = -walkState.sign;
          }
          walkState.lastX = pos.x;
          walkState.lastZ = pos.z;
          walkState.checkedAt = now;
        }
        let yaw = Math.atan2(-dx, -dz);
        if (now < walkState.avoidUntil) yaw += (walkState.sign * Math.PI) / 2;
        win.__netDebug?.setVirtualInput({
          moveX: 0,
          moveZ: -1,
          yaw,
          pitch: 0,
          buttons: sprintButton,
        });
      }, 70);
    },
    { targetX: x, targetZ: z, sprintButton: Button.Sprint },
  );
  await expect
    .poll(
      async () => {
        const dbg = await browserDebug(page);
        if (!dbg?.displayedPos) return Number.POSITIVE_INFINITY;
        return Math.hypot(dbg.displayedPos.x - x, dbg.displayedPos.z - z);
      },
      { timeout: 120_000, intervals: [200] },
    )
    .toBeLessThan(tolerance);
  await page.evaluate(() => {
    const win = window as unknown as { __walkTimer?: ReturnType<typeof setInterval> };
    if (win.__walkTimer) clearInterval(win.__walkTimer);
    win.__walkTimer = undefined;
  });
  await setVirtualInput(page, { moveX: 0, moveZ: 0, buttons: 0 });
  // Wait for server prediction reconciliation so subsequent reliable commands
  // (place/detonate/repair) are adjudicated at the intended position.
  await expect
    .poll(
      async () => {
        const dbg = await browserDebug(page);
        if (!dbg?.displayedPos || !dbg.authoritativePos) return Number.POSITIVE_INFINITY;
        return Math.hypot(
          dbg.displayedPos.x - dbg.authoritativePos.x,
          dbg.displayedPos.z - dbg.authoritativePos.z,
        );
      },
      { timeout: 8_000, intervals: [100] },
    )
    .toBeLessThan(0.35);
}

async function lookAt(page: Page, yaw: number, pitch: number): Promise<void> {
  await setVirtualInput(page, { yaw, pitch });
  // Wait until the server has processed an input after the look/move change
  // (reliable PlaceablesCommand races with datagram-style input latency).
  const marker = (await browserDebug(page))?.nextSeq ?? 0;
  await expect
    .poll(async () => (await browserDebug(page))?.lastProcessedSeq ?? 0, {
      timeout: 5_000,
      intervals: [50],
    })
    .toBeGreaterThan(marker + 1);
  await page.waitForTimeout(60);
}

async function aimAt(
  page: Page,
  targetX: number,
  targetZ: number,
  targetY = 0.75,
): Promise<void> {
  const dbg = await browserDebug(page);
  const pos = dbg?.displayedPos;
  if (!pos) throw new Error('missing browser position');
  const yaw = Math.atan2(-(targetX - pos.x), -(targetZ - pos.z));
  const dist = Math.max(0.5, Math.hypot(targetX - pos.x, targetZ - pos.z));
  const pitch = Math.atan2(targetY - (pos.y + 1.6), dist);
  await lookAt(page, yaw, pitch);
}

async function placeC4AndWait(page: Page, expectedActive: number): Promise<void> {
  await page.getByTestId('placeable-btn-c4').click();
  await expect
    .poll(
      async () =>
        (await browserDebug(page))?.placeables?.placeables.filter(
          (p) => p.kind === 'c4' && p.state === PlaceableStateValue.Active,
        ).length ?? 0,
      { timeout: 5_000, intervals: [100] },
    )
    .toBe(expectedActive);
}

test.describe('T24 placeables/fortifications browser + headless E2E', () => {
  test('place C4 → detonate/building destruction → fort place/destroy → repair', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `plc_${suffix}`;
    const nickname = `Plc_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    let support: HeadlessPlaceablesClient | null = null;
    try {
      const created = await api.post('/api/auth/register', {
        data: { username, password, nickname },
      });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      // Boosting: skip heavy WebGL rendering loop in headless SwiftShader so
      // the real network input loop runs at ~60Hz (still real browser UI).
      await page.addInitScript(() => {
        window.requestAnimationFrame = () => 0;
      });
      // Browser login → pick Engineer → join room.
      await page.goto('/?quality=low');
      // Hide the debug overlay in the tiny 480x300 E2E viewport so it does not
      // intercept UI clicks (tests use window.__worldDebug instead).
      await page.addStyleTag({
        content: '[data-testid="world-debug"]{display:none !important;}',
      });
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);
      await page.getByTestId('loadout-class-engineer').click();
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect
        .poll(async () => (await browserDebug(page))?.playerId ?? 0, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await expect
        .poll(async () => (await browserDebug(page))?.loadout?.classId ?? '', { timeout: 5_000 })
        .toBe('engineer');
      await expect
        .poll(async () => (await destructionSummary(page)) !== null, { timeout: 15_000 })
        .toBe(true);
      // #158：紧凑视口默认折叠左侧面板，按玩家路径点击「展开面板」后再验证工兵 HUD。
      await page.getByTestId('hud-panels-toggle').click();
      await expect(page.getByTestId('placeables-hud')).toBeVisible();
      const initialDestruction = await destructionSummary(page);
      const initial = await browserDebug(page);
      expect(initial).not.toBeNull();
      // Single official debug room pool: an empty roomId joins the same
      // available room as the browser.
      const roomId = '';

      // Support headless client joins the same room and walks toward an open
      // area near crate-1 concurrently with the browser.
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      support = new HeadlessPlaceablesClient(wsURL, accessToken, roomId, 'support');
      await support.connect();
      support.startLoop();
      await expect
        .poll(() => support!.playerId, { timeout: 5_000 })
        .toBeGreaterThan(0);
      support.setTarget({ x: -50, z: -50 });

      // Browser walks near destructible crate-1 at (-60, -40) south side.
      await walkTo(page, -60, -43, 1.0);

      // Step 1: place C4 on crate-1 surface and remotely detonate from safety.
      await aimAt(page, -60, -40, 0.75);
      await placeC4AndWait(page, 1);
      // Walk > explosion radius away before detonating.
      await walkTo(page, -60, -57, 1.2);
      await page.getByTestId('placeable-btn-detonate').click();
      await expect
        .poll(async () => (await browserDebug(page))?.placeableNotice ?? '', { timeout: 5_000 })
        .toContain('引爆');
      await expect
        .poll(
          async () =>
            (await browserDebug(page))?.placeables?.placeables.filter(
              (p) => p.kind === 'c4' && p.state === PlaceableStateValue.Active,
            ).length ?? 0,
          { timeout: 5_000 },
        )
        .toBe(0);
      await expect
        .poll(async () => (await destructionSummary(page))?.destroyed ?? 0, { timeout: 5_000 })
        .toBeGreaterThan(initialDestruction!.destroyed);

      // Step 2: support places sandbag near its target; browser destroys it with two C4.
      await expect
        .poll(() => support!.distanceTo(-50, -50), { timeout: 120_000, intervals: [200] })
        .toBeLessThan(1.6);
      support.setTarget(null);
      support.sendPlace('sandbag');
      const findSandbag = async (excludeId?: number): Promise<BrowserPlaceable | null> => {
        const dbg = await browserDebug(page);
        return (
          dbg?.placeables?.placeables.find(
            (p) =>
              p.kind === 'sandbag' &&
              p.state === PlaceableStateValue.Active &&
              p.id !== excludeId,
          ) ?? null
        );
      };
      await expect.poll(async () => Boolean(await findSandbag()), { timeout: 5_000 }).toBe(true);
      const fort1 = (await findSandbag())!;
      // Keep support out of the C4 blast radius while the fort is destroyed.
      support.setTarget({ x: -35, z: -50 });

      // Stand ~2.4m from fort1, aim toward it, place two C4 (cooldown spaced).
      const fort1Yaw = Math.atan2(-(fort1.posX - (-60)), -(fort1.posZ - (-56)));
      const standAngle = fort1Yaw + Math.PI; // opposite direction from fort
      await walkTo(
        page,
        fort1.posX - Math.sin(standAngle) * 2.4,
        fort1.posZ - Math.cos(standAngle) * 2.4,
        1.0,
      );
      await aimAt(page, fort1.posX, fort1.posZ, 0.55);
      await placeC4AndWait(page, 1);
      await page.waitForTimeout(650); // C4 place cooldown 0.5s
      await lookAt(
        page,
        Math.atan2(
          -(fort1.posX - (await browserDebug(page))!.displayedPos!.x),
          -(fort1.posZ - (await browserDebug(page))!.displayedPos!.z),
        ) + 0.28,
        Math.atan2(0.55 - 1.6, 2.4),
      );
      await placeC4AndWait(page, 2);

      // Back away and detonate both C4 to destroy fort1.
      const here = (await browserDebug(page))!.displayedPos!;
      const awayX = here.x - fort1.posX;
      const awayZ = here.z - fort1.posZ;
      const awayLen = Math.hypot(awayX, awayZ) || 1;
      await walkTo(page, fort1.posX + (awayX / awayLen) * 16, fort1.posZ + (awayZ / awayLen) * 16, 1.2);
      await expect
        .poll(
          () =>
            Math.hypot(
              support!.authority!.pos.x - fort1.posX,
              support!.authority!.pos.z - fort1.posZ,
            ),
          { timeout: 30_000, intervals: [150] },
        )
        .toBeGreaterThan(10);
      await page.getByTestId('placeable-btn-detonate').click();
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          const p = dbg?.placeables?.placeables.find((item) => item.id === fort1.id);
          return p?.state ?? -1;
        }, { timeout: 6_000 })
        .toBe(PlaceableStateValue.Destroyed);
      await expect
        .poll(async () => (await destructionSummary(page))?.rubbleBoxes ?? 0, { timeout: 5_000 })
        .toBeGreaterThanOrEqual(1);

      // Step 3: support moves and places a second sandbag; browser damages it
      // with one C4 then repairs it with the Engineer repair tool.
      // Move east away from the destroyed sandbag rubble.
      support.setTarget({ x: -45, z: -50 });
      await expect
        .poll(() => support!.distanceTo(-45, -50), { timeout: 20_000, intervals: [150] })
        .toBeLessThan(1.6);
      support.setTarget(null);
      support.sendPlace('sandbag');
      await expect
        .poll(async () => Boolean(await findSandbag(fort1.id)), { timeout: 5_000 })
        .toBe(true);
      const fort2 = (await findSandbag(fort1.id))!;
      support.setTarget({ x: -35, z: -50 });

      const cur = (await browserDebug(page))!.displayedPos!;
      const dx2 = fort2.posX - cur.x;
      const dz2 = fort2.posZ - cur.z;
      const len2 = Math.hypot(dx2, dz2) || 1;
      await walkTo(page, fort2.posX - (dx2 / len2) * 2.4, fort2.posZ - (dz2 / len2) * 2.4, 1.0);
      await aimAt(page, fort2.posX, fort2.posZ, 0.55);
      await placeC4AndWait(page, 1);
      const here2 = (await browserDebug(page))!.displayedPos!;
      const awayX2 = here2.x - fort2.posX;
      const awayZ2 = here2.z - fort2.posZ;
      const awayLen2 = Math.hypot(awayX2, awayZ2) || 1;
      await walkTo(page, fort2.posX + (awayX2 / awayLen2) * 12, fort2.posZ + (awayZ2 / awayLen2) * 12, 1.2);
      await expect
        .poll(
          () =>
            Math.hypot(
              support!.authority!.pos.x - fort2.posX,
              support!.authority!.pos.z - fort2.posZ,
            ),
          { timeout: 30_000, intervals: [150] },
        )
        .toBeGreaterThan(10);
      await page.getByTestId('placeable-btn-detonate').click();
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          const p = dbg?.placeables?.placeables.find((item) => item.id === fort2.id);
          return p && p.state === PlaceableStateValue.Active && p.health < p.maxHealth ? p.health : -1;
        }, { timeout: 6_000 })
        .toBeGreaterThan(0);
      const damaged = (await findSandbag(fort1.id))!.health;

      // Walk back within repair range and use HUD repair (Engineer allowed).
      const after = (await browserDebug(page))!.displayedPos!;
      const bx = fort2.posX - after.x;
      const bz = fort2.posZ - after.z;
      const blen = Math.hypot(bx, bz) || 1;
      await walkTo(page, fort2.posX - (bx / blen) * 1.6, fort2.posZ - (bz / blen) * 1.6, 0.6);
      await page.getByTestId('placeable-btn-repair').click();
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          const p = dbg?.placeables?.placeables.find((item) => item.id === fort2.id);
          return p && p.health > damaged ? p.health : -1;
        }, { timeout: 10_000, intervals: [100] })
        .toBeGreaterThan(damaged);
      await expect
        .poll(async () => {
          const dbg = await browserDebug(page);
          const p = dbg?.placeables?.placeables.find((item) => item.id === fort2.id);
          return p ? p.health === p.maxHealth && !p.repairing : false;
        }, { timeout: 15_000, intervals: [150] })
        .toBe(true);
      await expect
        .poll(async () => (await browserDebug(page))?.placeableNotice ?? '', { timeout: 5_000 })
        .toContain('修复完成');

      // Illegal request (Support placing C4) is denied reliably without
      // dropping either connection.
      support.sendPlace('c4');
      await expect
        .poll(
          () => support!.events.some((ev) => ev.kind === EventKind.PlaceableDenied),
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true);
      expect(support.ws?.readyState).toBe(1);
      // Session stayed connected through the whole path.
      await expect(page.getByTestId('net-status')).toHaveText('connected');
    } finally {
      support?.close();
      await api.dispose();
    }
  });
});
