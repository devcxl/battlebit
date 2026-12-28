import { request as playwrightRequest, test, expect } from '@playwright/test';
import {
  BeaconAction,
  Button,
  EventKind,
  MedicalAction,
  MessageType,
  PROTOCOL_VERSION,
  SpawnKind,
  SquadAction,
  decodeAuthorityState,
  decodeBeaconState,
  decodeEvent,
  decodeHandshakeAck,
  decodeMatchState,
  decodeMedicalState,
  decodeSnapshot,
  decodeSnapshotHeader,
  decodeSquadState,
  encodeBeaconRequest,
  encodeHandshake,
  encodeInput,
  encodeMedicalRequest,
  encodeRespawnRequest,
  encodeSquadRequest,
  messageTypeOf,
  type AuthorityState,
  type BeaconState,
  type HandshakeAck,
  type MatchState,
  type MedicalState,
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
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

class BeaconHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  medical: MedicalState | null = null;
  squad: SquadState | null = null;
  beacon: BeaconState | null = null;
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; text: string; actorId: number; targetId: number; param1: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly roomId = '',
    private readonly loadout?: { classId: string; primary: string; secondary: string; gadget: string; armor: string },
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
              clientVersion: 'e2e-beacon',
              capabilities: 0,
              nonce: 0,
              roomId: this.roomId,
              classId: this.loadout?.classId ?? '',
              primary: this.loadout?.primary ?? '',
              secondary: this.loadout?.secondary ?? '',
              gadget: this.loadout?.gadget ?? '',
              armor: this.loadout?.armor ?? '',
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
      case MessageType.MedicalState:
        this.medical = decodeMedicalState(data);
        break;
      case MessageType.SquadState:
        this.squad = decodeSquadState(data);
        break;
      case MessageType.BeaconState:
        this.beacon = decodeBeaconState(data);
        break;
      case MessageType.Snapshot: {
        const header = decodeSnapshotHeader(data);
        if (header.baselineTick === 0) decodeSnapshot(data);
        break;
      }
      case MessageType.Event: {
        const ev = decodeEvent(data);
        this.events.push({
          kind: ev.kind,
          text: ev.text,
          actorId: ev.actorId,
          targetId: ev.targetId,
          param1: ev.param1,
        });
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

  sendMedicalRequest(action: number, targetId = 0): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(copyBytes(encodeMedicalRequest({ action, targetId })));
  }

  sendBeaconRequest(action = BeaconAction.Place, pos?: { x: number; y: number; z: number }): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(
      copyBytes(
        encodeBeaconRequest({
          action,
          hasPos: Boolean(pos),
          posX: pos?.x ?? 0,
          posY: pos?.y ?? 0,
          posZ: pos?.z ?? 0,
        }),
      ),
    );
  }

  sendRespawnRequest(spawnId: string): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(copyBytes(encodeRespawnRequest({ spawnId })));
  }

  sendInput(moveX: number, moveZ: number, yaw: number, pitch: number, buttons: number): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.seq += 1;
    this.ws.send(
      copyBytes(encodeInput({ seq: this.seq, clientTick: this.seq * 2, moveX, moveZ, yaw, pitch, buttons })),
    );
  }

  startFollow(targetId: number, stopDistance: number): void {
    if (this.inputTimer) clearInterval(this.inputTimer);
    this.inputTimer = setInterval(() => {
      const target = this.squad?.members.find((m) => m.playerId === targetId);
      const pos = this.authority?.pos;
      if (!target || !pos) return;
      const dx = target.posX - pos.x;
      const dz = target.posZ - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= stopDistance) {
        this.sendInput(0, 0, this.authority?.yaw ?? 0, 0, 0);
        return;
      }
      this.sendInput(0, -1, Math.atan2(-dx, -dz), 0, Button.Sprint);
    }, 17);
  }

  startGoTo(x: number, z: number, stopDistance: number): void {
    if (this.inputTimer) clearInterval(this.inputTimer);
    this.inputTimer = setInterval(() => {
      const pos = this.authority?.pos;
      if (!pos) return;
      const dx = x - pos.x;
      const dz = z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= stopDistance) {
        this.sendInput(0, 0, this.authority?.yaw ?? 0, 0, 0);
        return;
      }
      this.sendInput(0, -1, Math.atan2(-dx, -dz), 0, Button.Sprint);
    }, 17);
  }

  startShootPoint(x: number, y: number, z: number): void {
    if (this.inputTimer) clearInterval(this.inputTimer);
    let cycleStart = Date.now();
    let reloading = false;
    let reloadAt = 0;
    let sentReload = false;
    this.inputTimer = setInterval(() => {
      const pos = this.authority?.pos;
      if (!pos) return;
      const dx = x - pos.x;
      const dz = z - pos.z;
      const horizontal = Math.hypot(dx, dz);
      if (horizontal < 0.5) return;
      const yaw = Math.atan2(-dx, -dz);
      const eyeY = pos.y + 1.4;
      const pitch = Math.atan2(y + 0.7 - eyeY, horizontal);
      const now = Date.now();
      if (!reloading && now - cycleStart > 3000) {
        reloading = true;
        reloadAt = now;
        sentReload = false;
      }
      if (reloading) {
        if (!sentReload) {
          this.sendInput(0, 0, yaw, pitch, Button.Reload);
          sentReload = true;
        } else {
          this.sendInput(0, 0, yaw, pitch, 0);
        }
        if (now - reloadAt > 2500) {
          reloading = false;
          cycleStart = now;
        }
        return;
      }
      this.sendInput(0, 0, yaw, pitch, Button.Fire | Button.ADS);
    }, 17);
  }

  stopInput(): void {
    if (this.inputTimer) {
      clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
    this.sendInput(0, 0, this.authority?.yaw ?? 0, 0, 0);
  }

  hasEvent(predicate: (ev: { kind: number; text: string; actorId: number; targetId: number; param1: number }) => boolean): boolean {
    return this.events.some(predicate);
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

test.describe('T28 squad spawn beacon', () => {
  test('leader places beacon → teammate respawns at beacon → enemy destroys → cooldown', async ({ page }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const username = `beacon_${suffix}`;
    const nickname = `Beacon_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: BeaconHeadlessClient[] = [];
    const previousTLSReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const created = await api.post('/api/auth/register', { data: { username, password, nickname } });
      expect(created.status()).toBe(201);
      const login = await api.post('/api/auth/login', { data: { username, password } });
      expect(login.status()).toBe(200);
      const accessToken = (await login.json()).accessToken as string;

      await page.goto('/');
      await expect(page.getByTestId('api-health')).toHaveText('正常');
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('密码').fill(password);
      await page.getByTestId('auth-submit').click();
      await expect(page.getByTestId('profile-nickname')).toHaveText(nickname);

      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect(page.getByTestId('battle-hud')).toBeVisible();
      await expect(page.getByTestId('beacon-hud')).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __netDebug?: { getDebug: () => { playerId: number; match: MatchState | null; beacons: BeaconState | null } };
              };
              const d = w.__netDebug?.getDebug();
              return Boolean(d && d.playerId > 0 && d.match && d.beacons);
            }),
          { timeout: 10_000 },
        )
        .toBe(true);
      const browserInfo = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: {
            getDebug: () => {
              playerId: number;
              roomId: string;
              match: MatchState | null;
              displayedPos: { x: number; y: number; z: number } | null;
            };
          };
        };
        const d = w.__netDebug.getDebug();
        return {
          playerId: d.playerId,
          roomId: d.roomId,
          team: d.match?.team ?? 0,
          pos: d.displayedPos,
        };
      });
      expect(browserInfo.team).toBe(1);
      expect(browserInfo.pos).not.toBeNull();
      const beaconPos = browserInfo.pos!;

      // Browser leader creates a squad; HUD shows leader beacon controls.
      await page.getByTestId('squad-create').click();
      await expect(page.getByTestId('squad-status')).toContainText('当前小队：', { timeout: 5000 });
      const squadId = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } };
        return w.__netDebug.getDebug().squad?.squadId ?? '';
      });
      await expect(page.getByTestId('beacon-place')).toBeEnabled({ timeout: 5000 });

      // Headless clients share the browser's room: red shooter + blue teammate.
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;
      const shooter = new BeaconHeadlessClient(wsURL, accessToken, browserInfo.roomId);
      await shooter.connect();
      headless.push(shooter);
      const mate = new BeaconHeadlessClient(wsURL, accessToken, browserInfo.roomId);
      await mate.connect();
      headless.push(mate);
      await expect
        .poll(() => Boolean(shooter.playerId > 0 && shooter.match && mate.playerId > 0 && mate.match), {
          timeout: 8000,
          intervals: [50],
        })
        .toBe(true);
      expect(shooter.match?.team).toBe(2);
      expect(mate.match?.team).toBe(1);
      mate.sendSquadRequest(SquadAction.Join, squadId);
      await expect
        .poll(() => mate.squad?.squadId === squadId && mate.squad.members.length === 2, {
          timeout: 5000,
          intervals: [50],
        })
        .toBe(true);

      // Browser leader places the beacon via HUD button; all clients see state.
      await page.getByTestId('beacon-place').click();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as {
                __netDebug: { getDebug: () => { beacons: BeaconState | null } };
              }).__netDebug.getDebug();
              return Boolean(d.beacons?.hasActiveBeacon && d.beacons.activeBeaconId);
            }),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(true);
      const beaconId = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { beacons: BeaconState | null } };
        }).__netDebug.getDebug();
        return d.beacons?.activeBeaconId ?? '';
      });
      expect(beaconId).not.toBe('');
      await expect(page.getByTestId('beacon-active')).toContainText(beaconId);
      await expect(page.getByTestId('beacon-place')).toBeDisabled();
      await expect
        .poll(() => Boolean(mate.beacon?.beacons.some((b) => b.id === beaconId) && shooter.beacon?.beacons.some((b) => b.id === beaconId)), {
          timeout: 5000,
          intervals: [100],
        })
        .toBe(true);
      expect(shooter.hasEvent((ev) => ev.kind === EventKind.BeaconPlaced && ev.text === beaconId)).toBe(true);

      // Teammate walks next to the beacon/leader, red shooter closes in (same
      // route as medical E2E), then downs the teammate.
      mate.startFollow(browserInfo.playerId, 2.4);
      shooter.startGoTo(30, -30, 4);
      await expect
        .poll(() => {
          const p = shooter.authority?.pos;
          return p ? Math.hypot(p.x - 30, p.z + 30) : 9999;
        }, { timeout: 90_000, intervals: [100] })
        .toBeLessThan(5);
      shooter.stopInput();
      shooter.startGoTo(-120, -120, 4);
      await expect
        .poll(() => {
          const p = shooter.authority?.pos;
          return p ? Math.hypot(p.x + 120, p.z + 120) : 9999;
        }, { timeout: 90_000, intervals: [100] })
        .toBeLessThan(5);
      shooter.stopInput();
      shooter.startGoTo(beaconPos.x, beaconPos.z, 22);
      await expect
        .poll(() => {
          const p = shooter.authority?.pos;
          return p ? Math.hypot(p.x - beaconPos.x, p.z - beaconPos.z) : 9999;
        }, { timeout: 30_000, intervals: [100] })
        .toBeLessThan(26);
      shooter.stopInput();
      await expect
        .poll(() => {
          const p = mate.authority?.pos;
          const b = mate.squad?.members.find((m) => m.playerId === browserInfo.playerId);
          if (!p || !b) return 999;
          return Math.hypot(p.x - b.posX, p.z - b.posZ);
        }, { timeout: 30_000, intervals: [100] })
        .toBeLessThan(2.6);
      mate.stopInput();
      // Step the teammate slightly to the side so the shooter's line to the
      // teammate doesn't graze the browser leader.
      mate.startGoTo(beaconPos.x, beaconPos.z + 2.0, 0.2);
      await expect
        .poll(() => {
          const p = mate.authority?.pos;
          return p ? Math.hypot(p.x - beaconPos.x, p.z - (beaconPos.z + 2.0)) : 999;
        }, { timeout: 10_000, intervals: [50] })
        .toBeLessThan(0.9);
      mate.stopInput();
      const matePos = mate.authority?.pos;
      expect(matePos).toBeTruthy();
      shooter.startShootPoint(matePos!.x, matePos!.y, matePos!.z);
      await expect
        .poll(() => Boolean(mate.medical?.downed), { timeout: 25_000, intervals: [50] })
        .toBe(true);
      shooter.stopInput();
      mate.sendMedicalRequest(MedicalAction.GiveUp, 0);
      await expect
        .poll(() => Boolean(mate.medical?.dead && mate.match?.canRespawn), {
          timeout: 8000,
          intervals: [100],
        })
        .toBe(true);
      // Respawn panel lists the squad beacon as an available spawn option.
      await expect
        .poll(() => Boolean(mate.match?.spawns.some((s) => s.id === `beacon:${beaconId}` && s.kind === SpawnKind.Beacon && s.available)), {
          timeout: 5000,
          intervals: [100],
        })
        .toBe(true);
      mate.sendRespawnRequest(`beacon:${beaconId}`);
      await expect
        .poll(() => {
          const ms = mate.medical;
          const pos = mate.authority?.pos;
          return Boolean(
            ms && !ms.dead && !ms.downed && pos &&
              Math.hypot(pos.x - beaconPos.x, pos.z - beaconPos.z) < 1.5 &&
              mate.hasEvent((ev) => ev.kind === EventKind.PlayerSpawned && ev.text === `beacon:${beaconId}`),
          );
        }, { timeout: 8000, intervals: [100] })
        .toBe(true);
      expect(mate.beacon?.beacons.some((b) => b.id === beaconId)).toBe(true);

      // Move both players off the beacon so enemy bullets hit the beacon.
      mate.startGoTo(beaconPos.x + 16, beaconPos.z, 0);
      await expect
        .poll(() => {
          const p = mate.authority?.pos;
          return p ? Math.hypot(p.x - beaconPos.x, p.z - beaconPos.z) : 0;
        }, { timeout: 15000, intervals: [100] })
        .toBeGreaterThan(10);
      mate.stopInput();
      // Browser leader steps sideways via virtual input (keeps game loop input).
      await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { setVirtualInput: (p: Record<string, number>) => void };
        };
        w.__netDebug.setVirtualInput({ moveX: 1, moveZ: 0, buttons: 0 });
      });
      await expect
        .poll(() => {
          const p = page.evaluate(() => {
            const d = (window as unknown as {
              __netDebug: { getDebug: () => { displayedPos: { x: number; z: number } | null } };
            }).__netDebug.getDebug();
            return d.displayedPos;
          });
          return p.then((pos) => (pos ? Math.hypot(pos.x - beaconPos.x, pos.z - beaconPos.z) : 0));
        }, { timeout: 8000, intervals: [100] })
        .toBeGreaterThan(1.5);
      await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { setVirtualInput: (p: Record<string, number>) => void };
        };
        w.__netDebug.setVirtualInput({ moveX: 0, moveZ: 0, buttons: 0 });
      });

      // Enemy destroys the beacon.
      shooter.startShootPoint(beaconPos.x, beaconPos.y + 0.2, beaconPos.z);
      await expect
        .poll(() => Boolean(shooter.beacon && !shooter.beacon.beacons.some((b) => b.id === beaconId)), {
          timeout: 25_000,
          intervals: [100],
        })
        .toBe(true);
      shooter.stopInput();
      await expect
        .poll(() => Boolean(shooter.hasEvent((ev) => ev.kind === EventKind.BeaconDestroyed && ev.text === beaconId)), {
          timeout: 5000,
          intervals: [100],
        })
        .toBe(true);
      await expect
        .poll(() => Boolean(mate.beacon && !mate.beacon.beacons.some((b) => b.id === beaconId)), {
          timeout: 5000,
          intervals: [100],
        })
        .toBe(true);

      // HUD reflects destruction + active cooldown and blocks replacement.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as {
                __netDebug: { getDebug: () => { beacons: BeaconState | null } };
              }).__netDebug.getDebug();
              return Boolean(d.beacons && !d.beacons.hasActiveBeacon && d.beacons.cooldownRemainingMs > 0);
            }),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(true);
      await expect(page.getByTestId('beacon-status')).toContainText('冷却中', { timeout: 5000 });
      await expect(page.getByTestId('beacon-place')).toBeDisabled();

      // Wait for cooldown (5s configured for E2E) then place a new beacon.
      await expect(page.getByTestId('beacon-place')).toBeEnabled({ timeout: 15000 });
      await page.getByTestId('beacon-place').click();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as {
                __netDebug: { getDebug: () => { beacons: BeaconState | null } };
              }).__netDebug.getDebug();
              return d.beacons?.activeBeaconId ?? '';
            }),
          { timeout: 5000, intervals: [100] },
        )
        .not.toBe('');
      const secondId = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { beacons: BeaconState | null } };
        }).__netDebug.getDebug();
        return d.beacons?.activeBeaconId ?? '';
      });
      expect(secondId).not.toBe(beaconId);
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
