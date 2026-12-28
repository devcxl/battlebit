import { CollisionWorld } from './collision';
import { GameSession } from './game-client';
import {
  EventKind,
  encodeEvent,
  encodeHandshakeAck,
  encodeLoadoutState,
  type Event,
  type LoadoutState,
} from '../protocol';
import { CombatEffects } from '../combat/effects';
import { computeEffectiveWeapon } from '../combat/attachments';
import {
  effectiveWeaponStatsFromConfig,
  serializeEffectiveStats,
} from '../combat/effective-stats';
import { getWeaponById, getWeaponsData } from '../combat/weapons';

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

function event(partial: Partial<Event> & Pick<Event, 'kind'>): Event {
  return {
    tick: 1,
    actorId: 0,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    dirX: 0,
    dirY: 0,
    dirZ: 0,
    ...partial,
  };
}

describe('GameSession T19 loadout effective stats and weapon feedback sync', () => {
  it('applies server-effective stats, switches weapon model id and local audio/recoil with attachments', async () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket;
    const sounds: string[] = [];
    const effects = new CombatEffects({ sound: (slot) => sounds.push(slot) });
    const session = new GameSession({
      token: 'test-token',
      url: 'ws://test',
      world: minimalWorld(),
      attachKeyboard: false,
      effects,
    });
    try {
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

      const m4a1 = getWeaponById('m4a1')!;
      const baseEff = effectiveWeaponStatsFromConfig(
        computeEffectiveWeapon(m4a1, ['red_dot', 'extended_mag']),
      );
      const serverEff = {
        ...baseEff,
        // Authoritative server overrides (simulating a different balance/source).
        damage: 33.5,
        recoil: { pitch: baseEff.recoil.pitch * 0.5, yaw: baseEff.recoil.yaw * 0.5 },
        audioSlot: 'weapon_fire_sniper',
      };
      const state: LoadoutState = {
        accepted: true,
        reason: '',
        classId: 'assault',
        primary: 'm4a1',
        secondary: 'm9',
        gadget: 'sledge_hammer',
        armor: 'heavy',
        bandages: 6,
        maxArmor: 50,
        maxHealth: 100,
        moveSpeedMultiplier: 1,
        damageReduction: 0.12,
        isCaptain: false,
        playerId: 1,
        applied: true,
        attachments: 'primary=extended_mag,primary=red_dot',
        effectiveStats: serializeEffectiveStats({ primary: serverEff }),
      };
      ws.deliver(encodeLoadoutState(state));
      expect(session.getDebug().loadout?.effectiveStats).toContain('"damage":33.5');

      // Local player + switched to primary weapon (numericId 110 = m4a1).
      ws.deliver(encodeEvent(event({ kind: EventKind.PlayerJoined, actorId: 1 })));
      ws.deliver(
        encodeEvent(
          event({
            kind: EventKind.WeaponSwitched,
            actorId: 1,
            param1: getWeaponById('m4a1')!.numericId,
            param2: 40,
            value: 140,
          }),
        ),
      );
      const active = session.getActiveWeaponConfig();
      expect(active.id).toBe('m4a1');
      expect(active.damage).toBe(33.5);
      expect(active.magazineSize).toBe(40);
      expect(active.recoil.pitch).toBeCloseTo(baseEff.recoil.pitch * 0.5, 9);
      expect(active.audioSlot).toBe('weapon_fire_sniper');
      expect(session.getLocalWeaponId()).toBe('m4a1');
      expect(session.resolveWeaponByNumericId(m4a1.numericId)?.damage).toBe(33.5);

      // Local fire feedback uses server-effective recoil and audio slot.
      session.combat.setLocalPlayerId(1);
      session.combat.initializeLocalWeapon(active);
      session.combat.onLocalFire({ x: 0, y: 1.4, z: 0 }, { x: 0, y: 0, z: -1 }, active);
      expect(session.combat.getState().recoilPitch).toBeCloseTo(active.recoil.pitch, 9);
      expect(sounds).toEqual(['weapon_fire_sniper']);

      // Weapon switch changes first-person weapon id (+ model key) and fire slot.
      const switchTo = (id: string) => {
        const w = getWeaponById(id)!;
        ws.deliver(
          encodeEvent(
            event({
              kind: EventKind.WeaponSwitched,
              actorId: 1,
              param1: w.numericId,
              param2: w.magazineSize,
              value: w.reserveAmmo,
            }),
          ),
        );
      };
      switchTo('m200');
      expect(session.getLocalWeaponId()).toBe('m200');
      expect(session.getActiveWeaponConfig().category).toBe('sniper');
      expect(session.getActiveWeaponConfig().audioSlot).toBe('weapon_fire_sniper');
      switchTo('ak74');
      expect(session.getLocalWeaponId()).toBe('ak74');
      expect(session.getActiveWeaponConfig().audioSlot).toBe('weapon_fire_rifle');
      // Every official weapon resolves to a distinct model id usable by WorldRenderer.
      const official = getWeaponsData().weapons.filter((w) => w.numericId >= 100);
      expect(official).toHaveLength(47);
      for (const w of official) {
        switchTo(w.id);
        expect(session.getLocalWeaponId()).toBe(w.id);
        expect(session.getActiveWeaponConfig().id).toBe(w.id);
      }
    } finally {
      session.disconnect();
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
