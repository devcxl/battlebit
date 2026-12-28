import { request as playwrightRequest, test, expect, type Page } from '@playwright/test';
import {
  Button,
  EventKind,
  MedicalAction,
  MessageType,
  PROTOCOL_VERSION,
  SquadAction,
  decodeAuthorityState,
  decodeEvent,
  decodeHandshakeAck,
  decodeMatchState,
  decodeMedicalState,
  decodeSnapshot,
  decodeSnapshotHeader,
  decodeSquadState,
  encodeHandshake,
  encodeInput,
  encodeMedicalRequest,
  encodeSquadRequest,
  messageTypeOf,
  type AuthorityState,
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
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

class MedicalHeadlessClient {
  ws: WebSocket | null = null;
  ack: HandshakeAck | null = null;
  authority: AuthorityState | null = null;
  match: MatchState | null = null;
  medical: MedicalState | null = null;
  squad: SquadState | null = null;
  entities = new Map<number, { x: number; y: number; z: number }>();
  playerId = 0;
  seq = 0;
  events: Array<{ kind: number; text: string; actorId: number; targetId: number; param1: number }> = [];
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private error: string | null = null;
  private lastKeyframeTick = 0;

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
              clientVersion: 'e2e-medical',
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
      case MessageType.Snapshot: {
        const header = decodeSnapshotHeader(data);
        if (header.baselineTick === 0) {
          const snap = decodeSnapshot(data);
          this.lastKeyframeTick = snap.tick;
          this.entities = new Map(
            snap.entities.map((e) => [e.id, { x: e.pos.x, y: e.pos.y, z: e.pos.z }]),
          );
        }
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

  sendInput(moveX: number, moveZ: number, yaw: number, pitch: number, buttons: number): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.seq += 1;
    this.ws.send(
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
  }

  startFollow(targetId: number, stopDistance: number): void {
    if (this.inputTimer) return;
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
    if (this.inputTimer) return;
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

  stopFollow(): void {
    if (this.inputTimer) {
      clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
    this.sendInput(0, 0, this.authority?.yaw ?? 0, 0, 0);
  }

  startShootPoint(x: number, y: number, z: number): void {
    if (this.inputTimer) {
      clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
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
      const pitch = Math.atan2(y + 1.0 - eyeY, horizontal);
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

test.describe('T20 medical and downed flow', () => {
  test('downed → drag → revive → self-heal → medic kit → give-up ticket → full spawn selection', async ({ page }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const username = `med_${suffix}`;
    const nickname = `Med_${suffix}`;
    const password = 'Passw0rd123';
    const api = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
    const headless: MedicalHeadlessClient[] = [];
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

      // Select Medic loadout in localStorage before joining (browser player is
      // the medic/victim so HUD covers self-heal and Medic Kit controls).
      await page.evaluate(() => {
        localStorage.setItem(
          'battlebit.loadout.v1',
          JSON.stringify({ classId: 'medic', primary: 'mp7', secondary: 'm9', gadget: 'medic_kit', armor: 'standard' }),
        );
      });
      await page.getByTestId('net-connect').click();
      await expect(page.getByTestId('net-status')).toHaveText('connected', { timeout: 10_000 });
      await expect(page.getByTestId('battle-hud')).toBeVisible();
      await expect(page.getByTestId('medical-hud')).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __netDebug?: { getDebug: () => { playerId: number; medical: MedicalState | null; loadout: { classId: string } | null } };
              };
              const d = w.__netDebug?.getDebug();
              return Boolean(d && d.playerId > 0 && d.medical && d.loadout?.classId === 'medic');
            }),
          { timeout: 10_000 },
        )
        .toBe(true);
      const browserInfo = await page.evaluate(() => {
        const w = window as unknown as {
          __netDebug: { getDebug: () => { playerId: number; match: { team: number } | null } };
        };
        const d = w.__netDebug.getDebug();
        return { playerId: d.playerId, team: d.match?.team ?? 0 };
      });
      expect(browserInfo.team).toBe(1);

      // Use the browser's actual assigned room id so all clients share one room.
      const roomId = await page.evaluate(() => {
        const d = (window as unknown as { __netDebug: { getDebug: () => { roomId: string } } }).__netDebug.getDebug();
        return d.roomId;
      });
      const wsURL = `${baseURL.replace(/^http/, 'ws')}/ws`;

      // Slot order: browser=1 blue, shooter=2 red, reviver=3 blue.
      const shooter = new MedicalHeadlessClient(wsURL, accessToken, roomId);
      await shooter.connect();
      headless.push(shooter);
      const reviver = new MedicalHeadlessClient(wsURL, accessToken, roomId, {
        classId: 'medic',
        primary: 'mp7',
        secondary: 'm9',
        gadget: 'medic_kit',
        armor: 'standard',
      });
      await reviver.connect();
      headless.push(reviver);
      await expect
        .poll(() => Boolean(shooter.playerId > 0 && shooter.match && reviver.playerId > 0 && reviver.match), {
          timeout: 8000,
          intervals: [50],
        })
        .toBe(true);
      expect(shooter.match?.team).toBe(2);
      expect(reviver.match?.team).toBe(1);

      // Browser creates a squad and the blue reviver joins it (for squad spawn).
      await page.getByTestId('squad-create').click();
      await expect(page.getByTestId('squad-status')).toContainText('当前小队：', { timeout: 5000 });
      const browserSquadId = await page.evaluate(() => {
        const w = window as unknown as { __netDebug: { getDebug: () => { squad: SquadState | null } } };
        return w.__netDebug.getDebug().squad?.squadId ?? '';
      });
      reviver.sendSquadRequest(SquadAction.Join, browserSquadId);
      await expect
        .poll(() => reviver.squad?.squadId === browserSquadId && reviver.squad.members.length === 2, {
          timeout: 5000,
          intervals: [50],
        })
        .toBe(true);

      // The headless browser in software-rendered Chromium has a throttled
      // main-loop, so the browser stays at its spawn while the headless
      // shooter moves into weapon range and the medic walks over to revive.
      const browserPos = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { displayedPos: { x: number; y: number; z: number } | null } };
        }).__netDebug.getDebug();
        return d.displayedPos;
      });
      expect(browserPos).not.toBeNull();
      const target = browserPos!;
      // Red shooter routes around the center cover and closes to under 50m;
      // blue medic walks directly from the blue spawn to the browser.
      reviver.startFollow(browserInfo.playerId, 2.5);
      shooter.startGoTo(30, -30, 4);
      await expect
        .poll(
          () => {
            const p = shooter.authority?.pos;
            return p ? Math.hypot(p.x - 30, p.z + 30) : 9999;
          },
          { timeout: 90_000, intervals: [100] },
        )
        .toBeLessThan(5);
      shooter.stopFollow();
      shooter.startGoTo(-120, -120, 4);
      await expect
        .poll(
          () => {
            const p = shooter.authority?.pos;
            return p ? Math.hypot(p.x + 120, p.z + 120) : 9999;
          },
          { timeout: 90_000, intervals: [100] },
        )
        .toBeLessThan(5);
      shooter.stopFollow();
      shooter.startGoTo(target.x, target.z, 22);
      await expect
        .poll(
          () => {
            const p = shooter.authority?.pos;
            return p ? Math.hypot(p.x - target.x, p.z - target.z) : 9999;
          },
          { timeout: 30_000, intervals: [100] },
        )
        .toBeLessThan(26);
      shooter.stopFollow();
      await expect
        .poll(() => {
          const p = reviver.authority?.pos;
          const browser = reviver.squad?.members.find((m) => m.playerId === browserInfo.playerId);
          if (!p || !browser) return 999;
          return Math.hypot(p.x - browser.posX, p.z - browser.posZ);
        }, { timeout: 30_000, intervals: [100] })
        .toBeLessThan(2.6);
      reviver.stopFollow();
      // Step the reviver slightly off the shooter's line of fire so stray
      // bullets aimed at the downed browser cannot down the reviver.
      reviver.startGoTo(target.x, target.z + 2.0, 0.2);
      await expect
        .poll(() => {
          const p = reviver.authority?.pos;
          return p ? Math.hypot(p.x - target.x, p.z - (target.z + 2.0)) : 999;
        }, { timeout: 10_000, intervals: [50] })
        .toBeLessThan(0.9);
      reviver.stopFollow();

      const ticketsBefore = await page.evaluate(() => {
        const d = (window as unknown as { __netDebug: { getDebug: () => { match: MatchState | null } } }).__netDebug.getDebug();
        return d.match?.blueTickets ?? -1;
      });

      // Shooter downs the browser player from ~50m.
      shooter.startShootPoint(target.x, target.y, target.z);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return Boolean(d?.medical?.downed);
            }),
          { timeout: 25_000, intervals: [50] },
        )
        .toBe(true);
      shooter.stopInput();
      await expect(page.getByTestId('medical-downed')).toBeVisible({ timeout: 5000 });
      await expect(page.getByTestId('hud-alive')).toHaveText('倒地');
      await expect(page.getByTestId('medical-input-restricted')).toContainText('无法开火');
      await expect(page.getByTestId('medical-bleed')).toContainText('流血倒计时');
      await expect(page.getByTestId('hud-crosshair')).toHaveCount(0);
      const ticketsAfterDown = await page.evaluate(() => {
        const d = (window as unknown as { __netDebug: { getDebug: () => { match: MatchState | null } } }).__netDebug.getDebug();
        return d.match?.blueTickets ?? -1;
      });
      expect(ticketsAfterDown).toBeCloseTo(ticketsBefore, 1);

      // Reviver drags the downed browser player and moves; browser follows.
      reviver.sendMedicalRequest(MedicalAction.DragToggle, browserInfo.playerId);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return d?.medical?.draggedBy ?? 0;
            }),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(reviver.playerId);
      await expect(page.getByTestId('medical-dragged-by')).toContainText(`玩家#${reviver.playerId}`);
      const moveStart = await page.evaluate(() => {
        const d = (window as unknown as { __netDebug: { getDebug: () => { authoritativePos: { x: number; z: number } | null } } }).__netDebug.getDebug();
        return d.authoritativePos ? { x: d.authoritativePos.x, z: d.authoritativePos.z } : { x: 0, z: 0 };
      });
      // Drag the victim toward the center and verify both the reviver and the
      // dragged browser player move.
      reviver.startGoTo(moveStart.x + 15, moveStart.z, 0);
      await expect
        .poll(
          () =>
            page.evaluate((startPos) => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { authoritativePos: { x: number; z: number } | null } } }).__netDebug.getDebug();
              const p = d.authoritativePos;
              return p ? Math.hypot(p.x - startPos.x, p.z - startPos.z) : 0;
            }, moveStart),
          { timeout: 5000, intervals: [100] },
        )
        .toBeGreaterThan(1.0);
      reviver.stopFollow();
      await expect
        .poll(
          () => {
            const rp = reviver.authority?.pos;
            const bp = reviver.entities.get(browserInfo.playerId);
            return rp && bp ? Math.hypot(rp.x - bp.x, rp.z - bp.z) : 999;
          },
          { timeout: 3000, intervals: [100] },
        )
        .toBeLessThan(2);
      reviver.sendMedicalRequest(MedicalAction.DragToggle, 0);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return d?.medical?.draggedBy ?? 0;
            }),
          { timeout: 3000, intervals: [100] },
        )
        .toBe(0);

      // Reviver revives the browser medic (2x medic speed ~2s).
      reviver.sendMedicalRequest(MedicalAction.Revive, browserInfo.playerId);
      await expect(page.getByTestId('medical-being-revived')).toBeVisible({ timeout: 4000 });
      await expect(page.getByTestId('medical-revive-progress')).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return d?.medical ? { downed: d.medical.downed, health: d.medical.health } : null;
            }),
          { timeout: 6000, intervals: [100] },
        )
        .toEqual({ downed: false, health: 50 });
      await expect(page.getByTestId('medical-downed')).toHaveCount(0);
      const ticketsAfterRevive = await page.evaluate(() => {
        const d = (window as unknown as { __netDebug: { getDebug: () => { match: MatchState | null } } }).__netDebug.getDebug();
        return d.match?.blueTickets ?? -1;
      });
      expect(ticketsAfterRevive).toBeCloseTo(ticketsBefore, 1);

      // Browser medic self-heals +40 via HUD button -> HP 90, bandages 20 -> 19.
      await page.getByTestId('medical-bandage-self').click();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return d?.medical ? { health: d.medical.health, bandages: d.medical.bandages } : null;
            }),
          { timeout: 5000, intervals: [100] },
        )
        .toEqual({ health: 90, bandages: 19 });
      await expect(page.getByTestId('medical-bandages')).toContainText('19/20');
      await expect(page.getByTestId('hud-bandages')).toContainText('绷带 19/20');

      // Browser medic uses Medic Kit sustained healing + places a healing pack.
      await page.getByTestId('medical-kit-toggle').click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
            return Boolean(d?.medical?.medicKitActive);
          }),
        )
        .toBe(true);
      await expect(page.getByTestId('medical-kit-state')).toContainText('持续治疗中');
      await page.getByTestId('medical-kit-place').click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
            return d?.medical?.kits.length ?? 0;
          }),
          { timeout: 5000, intervals: [100] },
        )
        .toBe(1);
      await expect(page.getByTestId('medical-kit-list')).toContainText('治疗包 #');

      // Second down: update the aim point to the browser's post-drag position
      // and fire again; browser gives up via HUD button.
      const movedPos = await page.evaluate(() => {
        const d = (window as unknown as {
          __netDebug: { getDebug: () => { displayedPos: { x: number; y: number; z: number } | null } };
        }).__netDebug.getDebug();
        return d.displayedPos;
      });
      const secondTarget = movedPos ?? target;
      shooter.startShootPoint(secondTarget.x, secondTarget.y, secondTarget.z);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return Boolean(d?.medical?.downed);
            }),
          { timeout: 25000, intervals: [100] },
        )
        .toBe(true);
      shooter.stopInput();
      await page.getByTestId('medical-give-up').click();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null; match: MatchState | null } } }).__netDebug.getDebug();
              return d?.medical ? { dead: d.medical.dead, downed: d.medical.downed } : null;
            }),
          { timeout: 5000, intervals: [100] },
        )
        .toEqual({ dead: true, downed: false });
      await expect
        .poll(async () => {
          const d = (await page.evaluate(() => {
            const w = window as unknown as { __netDebug: { getDebug: () => { match: MatchState | null } } };
            return w.__netDebug.getDebug().match;
          })) as MatchState | null;
          return d ? d.blueTickets : -1;
        }, { timeout: 5000, intervals: [100] })
        .toBeCloseTo(ticketsBefore - 1, 1);

      // MatchHud respawn panel: countdown and full spawn options (base/squad/beacon/vehicle).
      await expect(page.getByTestId('respawn-panel')).toBeVisible({ timeout: 5000 });
      await expect(page.getByTestId('respawn-status')).toContainText('重生倒计时');
      await expect(page.getByTestId('respawn-option-base')).toBeVisible();
      await expect(page.getByTestId(`respawn-option-squad:${reviver.playerId}`)).toBeVisible();
      await expect(page.getByTestId('respawn-option-beacon:demo-blue')).toBeVisible();
      await expect(page.getByTestId('respawn-option-vehicle:demo-blue')).toBeVisible();
      await expect(page.getByTestId('respawn-status')).toContainText('可重生', { timeout: 8000 });
      await page.getByTestId('respawn-option-beacon:demo-blue').click();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const d = (window as unknown as { __netDebug: { getDebug: () => { medical: MedicalState | null } } }).__netDebug.getDebug();
              return d?.medical ? { dead: d.medical.dead, downed: d.medical.downed, health: d.medical.health, bandages: d.medical.bandages, max: d.medical.maxBandages } : null;
            }),
          { timeout: 8000, intervals: [100] },
        )
        .toEqual({ dead: false, downed: false, health: 100, bandages: 20, max: 20 });
      await expect(page.getByTestId('respawn-panel')).toHaveCount(0);
      await expect(page.getByTestId('hud-alive')).toHaveText('存活');
      await expect(page.getByTestId('hud-bandages')).toContainText('绷带 20/20');
      expect(reviver.hasEvent((ev) => ev.kind === EventKind.PlayerRevived && ev.targetId === browserInfo.playerId)).toBe(true);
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
