import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  Button,
  encodeAuthorityState,
  encodeHandshakeAck,
  encodeMedicalState,
  decodeInput,
  MessageType,
  type MedicalState,
} from '../protocol';
import {
  getGameSettingsStore,
  reloadGameSettingsStoreForTests,
  updateGameSettings,
} from '../input/settings';
import { BASE_LOOK_SENSITIVITY, computeLookSensitivity } from '../render/camera-feel';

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

async function connectWithInput(spawnYaw = 0, spawnPitch = 0) {
  const original = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
  const session = new GameSession({
    token: 'test-token',
    url: 'ws://test',
    world: minimalWorld(),
    attachKeyboard: true,
  });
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
      yaw: spawnYaw,
      pitch: spawnPitch,
      flags: 1,
      stamina: 100,
    }),
  );
  return { session, ws, restore: () => {
    session.disconnect();
    (globalThis as { WebSocket?: unknown }).WebSocket = original;
  } };
}

function dispatchKey(type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function dispatchMouseMove(movementX: number, movementY: number) {
  const event = new MouseEvent('mousemove', { bubbles: true });
  Object.defineProperty(event, 'movementX', { value: movementX });
  Object.defineProperty(event, 'movementY', { value: movementY });
  window.dispatchEvent(event);
}

describe('GameSession event-driven input integration', () => {
  let cleanup: (() => void) | null = null;

  function stubStorage() {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => map.clear(),
    };
    vi.stubGlobal('localStorage', storage);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    stubStorage();
    reloadGameSettingsStoreForTests();
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (document as unknown as { pointerLockElement?: unknown }).pointerLockElement;
    reloadGameSettingsStoreForTests();
  });

  it('adopts the authoritative spawn yaw/pitch for the first input (faces map center)', async () => {
    const spawnYaw = -1.5;
    const spawnPitch = 0.08;
    const { session, ws, restore } = await connectWithInput(spawnYaw, spawnPitch);
    cleanup = restore;
    vi.advanceTimersByTime(17);
    const inputs = ws.inputs();
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    expect(inputs[0].yaw).toBeCloseTo(spawnYaw, 3);
    expect(inputs[0].pitch).toBeCloseTo(spawnPitch, 3);
    expect(session.getLocalPose()?.yaw).toBeCloseTo(spawnYaw, 3);
  });

  it('delivers a quick R tap as one Reload input tick (no lost press at low FPS)', async () => {
    const { ws, restore } = await connectWithInput();
    cleanup = restore;
    dispatchKey('keydown', 'KeyR');
    dispatchKey('keyup', 'KeyR');
    vi.advanceTimersByTime(17);
    const inputs = ws.inputs();
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    expect(inputs[inputs.length - 1].buttons & Button.Reload).toBe(Button.Reload);
    vi.advanceTimersByTime(17);
    const after = ws.inputs();
    expect(after[after.length - 1].buttons & Button.Reload).toBe(0);
  });

  it('reports fixed-step scheduler stats and catches up logic after simulated stall ticks', async () => {
    const { session, ws, restore } = await connectWithInput();
    cleanup = restore;
    dispatchKey('keydown', 'KeyR');
    dispatchKey('keyup', 'KeyR');
    vi.advanceTimersByTime(100);
    const inputs = ws.inputs();
    expect(inputs.length).toBeGreaterThanOrEqual(5);
    const scheduler = session.getDebug().scheduler;
    expect(scheduler).toBeDefined();
    expect(scheduler!.totalSteps).toBeGreaterThanOrEqual(5);
    expect(scheduler!.pendingMs).toBeGreaterThanOrEqual(0);
    expect(scheduler!.pendingMs).toBeLessThan(1000 / 60);
    expect(inputs[0].buttons & Button.Reload).toBe(Button.Reload);
  });

  it('ignores event.repeat and editable input targets', async () => {
    const { ws, restore } = await connectWithInput();
    cleanup = restore;
    dispatchKey('keydown', 'KeyR', { repeat: true });
    vi.advanceTimersByTime(17);
    expect(ws.inputs().every((i) => (i.buttons & Button.Reload) === 0)).toBe(true);

    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    dispatchKey('keydown', 'KeyR', {}, input);
    dispatchKey('keyup', 'KeyR', {}, input);
    vi.advanceTimersByTime(17);
    expect(ws.inputs().every((i) => (i.buttons & Button.Reload) === 0)).toBe(true);
    input.remove();
  });

  it('clears held keys/buffers when setInputBlocked(true) or pointer lock is lost', async () => {
    const { session, ws, restore } = await connectWithInput();
    cleanup = restore;
    const canvas = document.createElement('canvas');
    let locked: Element | null = canvas;
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => locked,
    });
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(session.isPointerLocked()).toBe(true);

    dispatchKey('keydown', 'KeyW');
    dispatchKey('keydown', 'Space');
    dispatchKey('keydown', 'KeyR');
    // 弹窗/菜单打开：立即释放并屏蔽输入。
    session.setInputBlocked(true);
    dispatchKey('keydown', 'KeyD');
    vi.advanceTimersByTime(17);
    const blocked = ws.inputs();
    const lastBlocked = blocked[blocked.length - 1];
    expect(lastBlocked.moveX).toBe(0);
    expect(lastBlocked.moveZ).toBe(0);
    expect(lastBlocked.buttons).toBe(0);
    session.setInputBlocked(false);

    // 重新按住 W，然后指针锁丢失（Esc/切窗）→ 立即释放，不粘键。
    dispatchKey('keydown', 'KeyW');
    vi.advanceTimersByTime(17);
    expect(ws.inputs()[ws.inputs().length - 1].moveZ).toBe(-1);
    locked = null;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(session.isPointerLocked()).toBe(false);
    vi.advanceTimersByTime(17);
    const released = ws.inputs()[ws.inputs().length - 1];
    expect(released.moveZ).toBe(0);
    expect(released.buttons).toBe(0);
    expect(session.getDebug().input?.pointerLocked).toBe(false);
  });

  it('applies look sensitivity, ADS FOV ratio, invert Y and ignores mouse delta without pointer lock', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    const { session, restore } = await connectWithInput();
    cleanup = restore;
    const canvas = document.createElement('canvas');
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => canvas,
    });

    // 未锁定时鼠标移动不改变视角。
    dispatchMouseMove(100, 0);
    vi.advanceTimersByTime(17);
    expect(session.getLocalPose()?.yaw).toBeCloseTo(0, 6);

    document.dispatchEvent(new Event('pointerlockchange'));
    dispatchMouseMove(100, 0);
    vi.advanceTimersByTime(17);
    expect(session.getLocalPose()?.yaw).toBeCloseTo(-100 * BASE_LOOK_SENSITIVITY, 6);

    // 右键 ADS 后同样的鼠标位移转角变小（tan(ads/2)/tan(hip/2)）。
    window.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    vi.advanceTimersByTime(17);
    expect(session.getLocalPose()?.aiming).toBe(true);
    const yawBeforeAds = session.getLocalPose()!.yaw;
    dispatchMouseMove(100, 0);
    vi.advanceTimersByTime(17);
    const adsDelta = Math.abs(session.getLocalPose()!.yaw - yawBeforeAds);
    const expectedAds = 100 * computeLookSensitivity(
      { fov: 90, sensitivity: 1, adsSensitivity: 1 },
      { aiming: true, aspect: 16 / 9 },
    );
    expect(adsDelta).toBeCloseTo(expectedAds, 6);
    expect(adsDelta).toBeLessThan(100 * BASE_LOOK_SENSITIVITY);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
    vi.advanceTimersByTime(17);

    // 灵敏度倍率与 Y 轴反转即时生效。
    updateGameSettings({ sensitivity: 2, invertY: true, fov: 100 });
    const pitchBefore = session.getLocalPose()!.pitch;
    dispatchMouseMove(0, 50);
    vi.advanceTimersByTime(17);
    expect(session.getLocalPose()!.pitch - pitchBefore).toBeCloseTo(50 * BASE_LOOK_SENSITIVITY * 2, 6);
    expect(getGameSettingsStore().get().invertY).toBe(true);
  });

  it('first canvas click only acquires pointer lock; the next click fires', async () => {
    const { ws, restore } = await connectWithInput();
    cleanup = restore;
    const canvas = document.createElement('canvas');
    const requestPointerLock = vi.fn();
    (canvas as unknown as { requestPointerLock: () => void }).requestPointerLock = requestPointerLock;
    document.body.appendChild(canvas);
    let locked: Element | null = null;
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => locked,
    });
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    expect(requestPointerLock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(17);
    expect(ws.inputs().every((i) => (i.buttons & Button.Fire) === 0)).toBe(true);

    locked = canvas;
    document.dispatchEvent(new Event('pointerlockchange'));
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    vi.advanceTimersByTime(17);
    const inputs = ws.inputs();
    expect(inputs[inputs.length - 1].buttons & Button.Fire).toBe(Button.Fire);
    canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    canvas.remove();
  });

  it('falls back to firing on a second canvas click if pointer lock never engages', async () => {
    const { ws, restore } = await connectWithInput();
    cleanup = restore;
    const canvas = document.createElement('canvas');
    const requestPointerLock = vi.fn();
    (canvas as unknown as { requestPointerLock: () => void }).requestPointerLock = requestPointerLock;
    document.body.appendChild(canvas);
    delete (document as unknown as { pointerLockElement?: unknown }).pointerLockElement;
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    vi.advanceTimersByTime(17);
    expect(ws.inputs().every((i) => (i.buttons & Button.Fire) === 0)).toBe(true);
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    vi.advanceTimersByTime(17);
    const inputs = ws.inputs();
    expect(inputs[inputs.length - 1].buttons & Button.Fire).toBe(Button.Fire);
    expect(requestPointerLock).toHaveBeenCalledTimes(2);
    canvas.remove();
  });

  it('reports downed/dragging restrictions and zeroes movement/combat input while downed', async () => {
    const { session, ws, restore } = await connectWithInput();
    cleanup = restore;
    const baseMedical: MedicalState = {
      tick: 2,
      playerId: 7,
      downed: true,
      dead: false,
      health: 0,
      maxHealth: 100,
      bleedingRemainingMs: 30000,
      bandages: 3,
      maxBandages: 3,
      bandageCooldownMs: 0,
      action: 0,
      actionTargetId: 0,
      actionProgress: 0,
      beingRevivedBy: 0,
      reviveProgress: 0,
      draggedBy: 0,
      draggingTargetId: 0,
      medicKitActive: false,
      medicKitRemainingMs: 0,
      medicKitCooldownMs: 0,
      medicKitPlaceCooldownMs: 0,
      kits: [],
      canGiveUp: true,
    };
    ws.deliver(encodeMedicalState(baseMedical));
    dispatchKey('keydown', 'KeyW');
    dispatchKey('keydown', 'KeyR');
    dispatchKey('keydown', 'KeyH');
    dispatchKey('keyup', 'KeyH');
    vi.advanceTimersByTime(17);
    const last = ws.inputs()[ws.inputs().length - 1];
    expect(last.moveZ).toBe(0);
    expect(last.buttons).toBe(0);
    expect(session.getDebug().input?.restriction?.code).toBe('downed');
    expect(session.getDebug().input?.restriction?.label).toContain('倒地');
    expect(session.getDebug().input?.lastActions).toContain('bandage');
    expect(session.getLocalPose()?.grounded).toBe(true);

    ws.deliver(encodeMedicalState({ ...baseMedical, downed: false, health: 80, draggingTargetId: 9 }));
    expect(session.getInputRestrictions().map((r) => r.code)).toContain('dragging');
    expect(session.getInputRestrictions()[0].label).toContain('拖拽玩家#9');
  });

  it('routes buffered discrete actions to server requests once per press', async () => {
    const { session, restore } = await connectWithInput();
    cleanup = restore;
    const videoSpy = vi.spyOn(session, 'requestEnterNearestVehicle');
    const medicalSpy = vi.spyOn(session, 'sendMedicalRequest');
    dispatchKey('keydown', 'KeyE');
    dispatchKey('keyup', 'KeyE');
    dispatchKey('keydown', 'KeyH');
    dispatchKey('keyup', 'KeyH');
    vi.advanceTimersByTime(17);
    expect(videoSpy).toHaveBeenCalledTimes(1);
    expect(medicalSpy).toHaveBeenCalledWith(2, 0);
    vi.advanceTimersByTime(17);
    expect(videoSpy).toHaveBeenCalledTimes(1);
    expect(session.getDebug().input?.lastActions).toEqual([]);
  });
});
