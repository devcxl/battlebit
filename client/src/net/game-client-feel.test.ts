import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  Button,
  decodeInput,
  encodeAuthorityState,
  encodeHandshakeAck,
  MessageType,
} from '../protocol';
import { getWeaponById } from '../combat/weapons';
import {
  getGameSettingsStore,
  reloadGameSettingsStoreForTests,
  updateGameSettings,
} from '../input/settings';

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  binaryType = '';
  readyState = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  sent: Uint8Array[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.last = this;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  send(data: ArrayBuffer | Uint8Array): void {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
    this.sent.push(bytes.slice());
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  deliver(frame: Uint8Array): void {
    const copy = new Uint8Array(frame);
    this.onmessage?.({ data: copy.buffer } as MessageEvent);
  }

  inputs() {
    return this.sent
      .filter((bytes) => bytes[0] === MessageType.ClientInput)
      .map((bytes) => decodeInput(bytes));
  }
}

function minimalWorld(): CollisionWorld {
  const samples = 3;
  return new CollisionWorld({
    formatVersion: 1,
    mapId: 'test',
    terrain: {
      size: 100,
      resolution: 50,
      samplesPerSide: samples,
      heights: Array.from({ length: samples * samples }, () => 0),
    },
    staticBoxes: [],
  });
}

async function connectSession() {
  const original = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
  const session = new GameSession({
    token: 'test-token',
    url: 'ws://test',
    world: minimalWorld(),
    attachKeyboard: false,
  });
  session.combat.initializeLocalWeapon(getWeaponById('m4a1')!);
  const connectPromise = session.connect();
  const ws = FakeWebSocket.last!;
  ws.open();
  ws.deliver(
    encodeHandshakeAck({
      accepted: true,
      errorCode: 0,
      protocolVersion: 1,
      message: 'ok',
      serverTimeMs: 1,
      roomId: 'room-1',
      queued: false,
      queuePosition: 0,
    }),
  );
  await connectPromise;
  ws.deliver(
    encodeAuthorityState({
      tick: 1,
      playerId: 7,
      lastProcessedSeq: 0,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      flags: 1,
      stamina: 100,
    }),
  );
  return {
    session,
    ws,
    restore: () => {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    },
  };
}

describe('GameSession shooting feel (#154)', () => {
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => map.clear(),
    });
    reloadGameSettingsStoreForTests();
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    reloadGameSettingsStoreForTests();
  });

  it('held fire produces automatic cadence shots, local weapon recoil input offset, spread state and unchanged server authority', async () => {
    const { session, ws, restore } = await connectSession();
    cleanup = restore;
    session.setVirtualInput({ buttons: Button.Fire });
    vi.advanceTimersByTime(1000);
    const inputs = ws.inputs();
    expect(inputs.length).toBeGreaterThan(20);
    // 非首发 tick 的左上抬导致发送 pitch 增加（合法 ClientInput 输入，不改服务器弹道公式）。
    const maxPitch = Math.max(...inputs.map((i) => i.pitch));
    expect(maxPitch).toBeGreaterThan(0);
    // 1 秒内自动射击计数 > 1（不再只按一次边沿）。
    expect(session.combat.getFireCount()).toBeGreaterThan(5);
    const feel = session.getWeaponFeelDebug();
    expect(feel.totalShots).toBeGreaterThan(5);
    expect(feel.shotIndex).toBeGreaterThan(0);
    expect(feel.spreadRad).toBeGreaterThan(0);
    const state = session.combat.getState();
    expect(state.feel?.spreadRad).toBeGreaterThan(0);
    expect(state.feel?.ads).toBe(false);
    // 本地视觉不预测服务器弹药扣减（HUD 弹药仍为权威快照值）。
    expect(session.combat.getState().hud.ammo).toBe(30);

    // 松开开火后停火复位后坐。
    session.setVirtualInput({ buttons: 0 });
    vi.advanceTimersByTime(1200);
    const recovered = session.getWeaponFeelDebug();
    expect(Math.abs(recovered.aimOffsetPitch)).toBeLessThan(0.002);
    expect(recovered.shotIndex).toBe(0);
  });

  it('ADS state narrows spread and reports aiming to HUD feel state', async () => {
    const { session, ws, restore } = await connectSession();
    cleanup = restore;
    session.setVirtualInput({ buttons: Button.ADS });
    vi.advanceTimersByTime(600);
    const feel = session.getWeaponFeelDebug();
    expect(feel.adsBlend).toBeGreaterThan(0.95);
    expect(feel.spreadRad).toBeCloseTo(getWeaponById('m4a1')!.spread.ads, 3);
    expect(session.combat.getState().feel?.ads).toBe(true);
    expect(ws.inputs().length).toBeGreaterThan(0);
  });

  it('hit-stop only affects local presentation time scale and never blocks input/network ticks', async () => {
    const { session, ws, restore } = await connectSession();
    cleanup = restore;
    const fb = session.combat.getFeedbackController();
    fb.onLocalKill(true);
    expect(session.combat.getHitStopTimeScale()).toBe(0);
    session.setVirtualInput({ moveZ: -1 });
    const before = ws.inputs().length;
    vi.advanceTimersByTime(100);
    const after = ws.inputs().length;
    // 输入仍以 60Hz 正常发送，逻辑 tick/预测不被 hit-stop 阻塞。
    expect(after - before).toBeGreaterThanOrEqual(5);
    expect(ws.inputs().some((i) => i.moveZ < 0)).toBe(true);
    // hit-stop 由真实时间衰减，结束后恢复时间缩放。
    expect(session.combat.getHitStopTimeScale()).toBe(1);
    expect(fb.getState().hitStopRemaining).toBe(0);
  });

  it('reduced motion and hit-stop scale settings propagate to feedback/feel', async () => {
    const { session, ws, restore } = await connectSession();
    cleanup = restore;
    updateGameSettings({ reducedMotion: true, hitStopScale: 0.5 });
    vi.advanceTimersByTime(20);
    const result = session.combat.getFeedbackController().onLocalKill(false);
    // 0.06 * 0.5 (scale) * 0.25 (reduced motion) = 0.0075s
    expect(result.hitStopApplied).toBeCloseTo(0.0075, 6);
    expect(session.getWeaponFeelDebug().reducedMotion).toBe(true);
    updateGameSettings({ hitStopScale: 0 });
    vi.advanceTimersByTime(20);
    expect(session.combat.getFeedbackController().onLocalKill(false).hitStopApplied).toBe(0);
    expect(getGameSettingsStore().get().reducedMotion).toBe(true);
    expect(ws.inputs().length).toBeGreaterThan(0);
  });
});
