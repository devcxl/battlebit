import { EventKind, type Event } from '../protocol';
import { getWeaponByNumericId } from '../combat/weapons';
import { rpgNumericId } from '../combat/engineer';
import { defaultAudioManifest } from './manifest-data';
import { defaultAudioAssetUrls } from './manifest-data';
import type { AudioManifest, PlayOptions, PlayResult, Vec3Position } from './types';

/**
 * Event -> sound mapping table. Each logical game event maps to one or more
 * manifest audio slots (random variants), with per-event global throttling and
 * optional spatial merge radius. Slots themselves carry concurrency caps,
 * priority, distance attenuation and loop/spatial flags.
 */
export interface SoundEventMapping {
  key: string;
  description: string;
  variants: string[];
  throttleMs: number;
  scope?: 'global' | 'actor';
  measure?: 'interval' | 'once';
  mergeDistance?: number;
  priority?: number;
  volume?: number;
  spatial?: boolean;
  reserved?: boolean;
}

function mapping(
  key: string,
  description: string,
  variants: string[],
  throttleMs: number,
  extra: Partial<SoundEventMapping> = {},
): SoundEventMapping {
  return { key, description, variants, throttleMs, ...extra };
}

const entries: SoundEventMapping[] = [
  // Weapon fire per major weapon category (T13 existing weapons + T18 categories).
  mapping('weapon_fire_ar', 'Assault rifle / rifle fire', ['weapon_fire_rifle'], 24, { mergeDistance: 1.5 }),
  mapping('weapon_fire_pistol', 'Pistol fire', ['weapon_fire_pistol'], 40, { mergeDistance: 1 }),
  mapping('weapon_fire_carbine', 'Carbine fire', ['weapon_fire_carbine'], 26, { mergeDistance: 1.5 }),
  mapping('weapon_fire_pdw', 'PDW fire', ['weapon_fire_pdw'], 26, { mergeDistance: 1 }),
  mapping('weapon_fire_smg', 'SMG fire', ['weapon_fire_smg'], 28, { mergeDistance: 1 }),
  mapping('weapon_fire_lsg', 'LSG shotgun fire', ['weapon_fire_lsg'], 120, { mergeDistance: 2 }),
  mapping('weapon_fire_lmg', 'LMG fire', ['weapon_fire_lmg'], 22, { mergeDistance: 2 }),
  mapping('weapon_fire_dmr', 'DMR fire', ['weapon_fire_dmr'], 70, { mergeDistance: 2 }),
  mapping('weapon_fire_sniper', 'Sniper rifle fire', ['weapon_fire_sniper'], 140, { mergeDistance: 3 }),
  mapping('weapon_reload', 'Weapon reload', ['weapon_reload'], 120),
  mapping('weapon_dry_fire', 'Empty magazine dry fire', ['weapon_dry_fire'], 150),
  mapping('weapon_switch', 'Weapon switch', ['weapon_switch'], 80),
  mapping('weapon_ads', 'Aim down sights', ['weapon_ads'], 80),
  // Movement.
  mapping('footstep', 'Player footstep variants', ['player_footstep', 'player_footstep_alt'], 120, { mergeDistance: 0.5 }),
  mapping('sprint', 'Sprint footstep', ['player_sprint'], 150, { mergeDistance: 0.5 }),
  mapping('jump', 'Jump / vault', ['player_jump'], 200),
  mapping('land', 'Landing', ['player_land'], 180),
  // Combat feedback (UI/non-spatial).
  mapping('hit', 'Hit marker', ['hit_marker'], 45, { spatial: false }),
  mapping('headshot', 'Headshot marker', ['headshot_marker'], 45, { spatial: false }),
  mapping('kill', 'Kill confirmation', ['kill_confirm'], 70, { spatial: false }),
  mapping('damage_taken', 'Local player damage feedback', ['damage_taken'], 80, { spatial: false }),
  mapping('player_death', 'Player death', ['player_death'], 60),
  mapping('bullet_impact_world', 'World bullet impact', ['bullet_impact_world'], 30, { mergeDistance: 1 }),
  mapping('bullet_impact_flesh', 'Flesh bullet impact', ['bullet_impact_flesh'], 35, { mergeDistance: 1 }),
  mapping('explosion', 'Explosion', ['explosion'], 55, { mergeDistance: 5 }),
  mapping('grenade_throw', 'Grenade throw', ['grenade_throw'], 120),
  mapping('grenade_bounce', 'Grenade bounce', ['grenade_bounce'], 90),
  // Medical (T20 integration placeholders).
  mapping('medical_bandage', 'Bandage use', ['medical_bandage_use'], 120),
  mapping('medical_revive', 'Revive interaction', ['medical_revive'], 120),
  mapping('medical_kit', 'Medic kit placement', ['medical_kit_place'], 150),
  mapping('player_downed', 'Local player downed warning', ['player_downed'], 200, { spatial: false }),
  // Destruction (T21 events).
  mapping('part_damaged', 'Destructible part damaged', ['part_damaged'], 50, { mergeDistance: 1 }),
  mapping('part_destroyed', 'Destructible part destroyed', ['part_destroyed'], 55, { mergeDistance: 2 }),
  mapping('structure_collapsed', 'Structure collapsed', ['structure_collapsed'], 120, { mergeDistance: 5 }),
  mapping('rubble_debris', 'Rubble and debris', ['rubble_debris'], 90, { mergeDistance: 2 }),
  // Vehicles (T23 integration placeholders).
  mapping('vehicle_engine', 'Vehicle engine loop', ['vehicle_engine'], 200),
  mapping('vehicle_engine_heli', 'Helicopter rotor loop', ['vehicle_engine_heli'], 200),
  mapping('vehicle_horn', 'Vehicle horn', ['vehicle_horn'], 150),
  mapping('vehicle_collision', 'Vehicle collision', ['vehicle_collision'], 80, { mergeDistance: 2 }),
  mapping('vehicle_weapon', 'Vehicle mounted weapon', ['vehicle_weapon'], 40, { mergeDistance: 2 }),
  // UI / announcements (non-spatial).
  mapping('ui_click', 'UI click', ['ui_click'], 30, { spatial: false }),
  mapping('ui_confirm', 'UI confirm', ['ui_confirm'], 60, { spatial: false }),
  mapping('ui_error', 'UI error', ['ui_error'], 80, { spatial: false }),
  mapping('ui_countdown', 'Countdown tick', ['ui_countdown'], 500, { spatial: false }),
  mapping('ui_announce', 'Match announcement', ['ui_announce'], 250, { spatial: false }),
  mapping('ui_capture', 'Control point captured', ['ui_capture'], 300, { spatial: false }),
  mapping('ui_score', 'Score chime', ['ui_score'], 80, { spatial: false }),
  mapping('ui_match_end', 'Match ended sting', ['ui_match_end'], 500, { spatial: false }),
  mapping('ui_ticket_warning', 'Low-tickets warning', ['ui_ticket_warning'], 500, { spatial: false }),
  mapping('ui_victory', 'Victory result sting', ['ui_victory'], 500, { spatial: false }),
  mapping('ui_defeat', 'Defeat result sting', ['ui_defeat'], 500, { spatial: false }),
  mapping('ambience_wind', 'Ambient wind loop', ['ambience_wind'], 2000, { spatial: false }),
  mapping('ambience_battlefield', 'Distant battlefield ambience loop', ['ambience_battlefield'], 2000, { spatial: false }),
  // Future gameplay systems (T20/T23/T24/T25/T26/T30-T32) reserved hooks.
  mapping('future_medical_downed', 'T20 downed event reserved hook', ['player_downed'], 200, { reserved: true }),
  mapping('future_medical_kit_tick', 'T20 medic kit tick reserved hook', ['medical_kit_place'], 400, { reserved: true }),
  mapping('future_vehicle_destroyed', 'T23 vehicle destroyed reserved hook', ['explosion'], 120, { reserved: true }),
  mapping('future_vehicle_enter', 'T23 vehicle enter reserved hook', ['vehicle_collision'], 150, { reserved: true }),
  mapping('future_deployable_place', 'T24 deployable place reserved hook', ['weapon_switch'], 120, { reserved: true }),
  mapping('future_beacon_place', 'T25 squad beacon place reserved hook', ['ui_confirm'], 150, { reserved: true, spatial: false }),
  mapping('future_beacon_destroyed', 'T25 squad beacon destroyed reserved hook', ['part_destroyed'], 120, { reserved: true }),
  mapping('future_marker_ping', 'T25 squad marker ping reserved hook', ['ui_click'], 100, { reserved: true, spatial: false }),
  mapping('future_squad_join', 'T25 squad join reserved hook', ['ui_confirm'], 150, { reserved: true, spatial: false }),
  mapping('future_chat_message', 'T30 chat message reserved hook', ['ui_click'], 120, { reserved: true, spatial: false }),
  mapping('future_match_start', 'T30 match start reserved hook', ['ui_countdown'], 500, { reserved: true, spatial: false }),
  mapping('future_class_changed', 'T31 class changed reserved hook', ['weapon_switch'], 150, { reserved: true, spatial: false }),
];

export const SOUND_EVENT_MAP: Record<string, SoundEventMapping> = Object.fromEntries(
  entries.map((e) => [e.key, e]),
);

export const SOUND_EVENT_MAPPINGS: readonly SoundEventMapping[] = entries;

const WEAPON_SLOT_TO_EVENT: Record<string, string> = {
  weapon_fire_rifle: 'weapon_fire_ar',
  weapon_fire_pistol: 'weapon_fire_pistol',
  weapon_fire_carbine: 'weapon_fire_carbine',
  weapon_fire_pdw: 'weapon_fire_pdw',
  weapon_fire_smg: 'weapon_fire_smg',
  weapon_fire_lsg: 'weapon_fire_lsg',
  weapon_fire_lmg: 'weapon_fire_lmg',
  weapon_fire_dmr: 'weapon_fire_dmr',
  weapon_fire_sniper: 'weapon_fire_sniper',
  weapon_switch: 'weapon_switch',
  weapon_ads: 'weapon_ads',
  weapon_reload: 'weapon_reload',
  weapon_dry_fire: 'weapon_dry_fire',
};

const WEAPON_CATEGORY_TO_SLOT: Record<string, string> = {
  ar: 'weapon_fire_rifle',
  rifle: 'weapon_fire_rifle',
  carbine: 'weapon_fire_carbine',
  pdw: 'weapon_fire_pdw',
  smg: 'weapon_fire_smg',
  lsg: 'weapon_fire_lsg',
  lmg: 'weapon_fire_lmg',
  dmr: 'weapon_fire_dmr',
  sniper: 'weapon_fire_sniper',
  pistol: 'weapon_fire_pistol',
};

const PRIMARY_EVENT_BY_SLOT: Record<string, string> = {};
for (const item of entries) {
  if (item.reserved) continue;
  for (const slot of item.variants) {
    if (!(slot in PRIMARY_EVENT_BY_SLOT)) PRIMARY_EVENT_BY_SLOT[slot] = item.key;
  }
}

/** Returns the mapping event key for a weapon config category. */
export function weaponFireCategorySlot(category: string): string {
  return WEAPON_CATEGORY_TO_SLOT[category] ?? 'weapon_fire_rifle';
}

/** Returns the fire mapping key for a weapon numeric id (T13/T18). */
export function weaponFireEventKey(numericId: number): string {
  const weapon = getWeaponByNumericId(numericId);
  if (!weapon) return 'weapon_fire_ar';
  const slot = WEAPON_SLOT_TO_EVENT[weapon.audioSlot]
    ? weapon.audioSlot
    : weaponFireCategorySlot(weapon.category);
  return WEAPON_SLOT_TO_EVENT[slot] ?? 'weapon_fire_ar';
}

/** Returns the primary mapping key that plays a manifest slot. */
export function soundEventKeyForSlot(slotId: string): string | undefined {
  return PRIMARY_EVENT_BY_SLOT[slotId];
}

export interface SoundTrigger {
  key: string;
  position?: Vec3Position;
  volume?: number;
  actorId?: number;
  priority?: number;
  /** Optional explicit time override (used by deterministic tests). */
  nowMs?: number;
}

export type SoundTriggerOptions = Omit<SoundTrigger, 'key'>;

export interface SoundEventContext {
  localPlayerId?: number;
  /** Local player's team (1 blue / 2 red) for victory/defeat result stings. */
  localTeam?: number;
  localPosition?: Vec3Position;
  lookupPosition?: (entityId: number) => Vec3Position | undefined;
}

function eventPos(ev: Event): Vec3Position {
  return { x: ev.posX ?? 0, y: ev.posY ?? 0, z: ev.posZ ?? 0 };
}

function hasEventPos(ev: Event): boolean {
  return (ev.posX ?? 0) !== 0 || (ev.posY ?? 0) !== 0 || (ev.posZ ?? 0) !== 0;
}

/**
 * Maps an authoritative protocol Event to zero or more sound triggers.
 * Local actions already echoed on the client (e.g. local ShotFired) are
 * skipped to avoid double playback.
 */
export function mapServerEventToSounds(ev: Event, ctx: SoundEventContext = {}): SoundTrigger[] {
  const localId = ctx.localPlayerId ?? 0;
  const isLocalActor = localId !== 0 && ev.actorId === localId;
  const isLocalTarget = localId !== 0 && ev.targetId === localId;
  const lookup = (id: number): Vec3Position | undefined =>
    ctx.lookupPosition?.(id) ?? (id === localId ? ctx.localPosition : undefined);

  switch (ev.kind) {
    case EventKind.ShotFired: {
      // RPG-7 uses the heavy launch audio even for the local player (the local
      // fire echo only predicts primary weapon shots).
      if (ev.param1 === rpgNumericId()) {
        return [
          {
            key: 'weapon_fire_sniper',
            position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId),
            actorId: ev.actorId,
            volume: 0.9,
          },
        ];
      }
      if (isLocalActor) return [];
      return [
        {
          key: weaponFireEventKey(ev.param1),
          position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId),
          actorId: ev.actorId,
        },
      ];
    }
    case EventKind.RPGExploded: {
      return [{ key: 'explosion', position: eventPos(ev), actorId: ev.actorId, volume: 0.95 }];
    }
    case EventKind.VehicleShellExploded: {
      return [{ key: 'explosion', position: eventPos(ev), actorId: ev.actorId, volume: 0.9 }];
    }
    case EventKind.AmmoVariantChanged: {
      if (isLocalActor) return [{ key: 'weapon_switch', volume: 0.7 }];
      return [];
    }
    case EventKind.RepairState: {
      return [];
    }
    case EventKind.ToolDenied: {
      return isLocalActor ? [{ key: 'ui_error', volume: 0.6 }] : [];
    }
    case EventKind.ReloadStarted: {
      if (isLocalActor) {
        return [{ key: 'weapon_reload', volume: 0.7, nowMs: undefined }];
      }
      const pos = lookup(ev.actorId);
      return pos ? [{ key: 'weapon_reload', position: pos, actorId: ev.actorId }] : [];
    }
    case EventKind.ReloadFinished: {
      return [];
    }
    case EventKind.WeaponSwitched: {
      if (isLocalActor) return [{ key: 'weapon_switch' }];
      const pos = lookup(ev.actorId);
      return pos ? [{ key: 'weapon_switch', position: pos, actorId: ev.actorId }] : [];
    }
    case EventKind.CombatDamage: {
      const out: SoundTrigger[] = [];
      const headshot = (ev.param2 & 1) !== 0;
      if (isLocalActor) {
        out.push({ key: headshot ? 'headshot' : 'hit', volume: 0.9 });
      }
      if (isLocalTarget) {
        out.push({ key: 'damage_taken', volume: 0.8 });
      }
      if (!isLocalActor && !isLocalTarget) {
        const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
        if (pos) out.push({ key: 'bullet_impact_flesh', position: pos, actorId: ev.targetId });
      }
      return out;
    }
    case EventKind.BulletImpact: {
      const surface = ev.param1;
      const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
      if (surface === 0) {
        return [{ key: 'bullet_impact_world', position: pos, actorId: ev.actorId }];
      }
      if (surface === 1) {
        return [{ key: 'bullet_impact_flesh', position: pos, actorId: ev.targetId }];
      }
      return [];
    }
    case EventKind.PlayerDied: {
      const out: SoundTrigger[] = [];
      if (isLocalActor) out.push({ key: 'kill', volume: 0.9 });
      if (isLocalTarget) {
        out.push({ key: 'player_downed' });
        out.push({ key: 'player_death', position: ctx.localPosition, actorId: ev.targetId });
      } else {
        const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
        if (pos) out.push({ key: 'player_death', position: pos, actorId: ev.targetId });
      }
      return out;
    }
    case EventKind.GrenadeThrown: {
      const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId);
      return [{ key: 'grenade_throw', position: pos, actorId: ev.actorId }];
    }
    case EventKind.PartDamaged: {
      return [{ key: 'part_damaged', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.PartDestroyed: {
      const pos = eventPos(ev);
      return [
        { key: 'part_destroyed', position: pos, actorId: ev.actorId },
        { key: 'rubble_debris', position: pos, actorId: ev.actorId, volume: 0.65 },
      ];
    }
    case EventKind.StructureCollapsed: {
      const pos = eventPos(ev);
      return [
        { key: 'structure_collapsed', position: pos, actorId: ev.actorId },
        { key: 'rubble_debris', position: pos, actorId: ev.actorId, volume: 0.85 },
      ];
    }
    case EventKind.VehicleGunFired: {
      const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
      return [{ key: 'vehicle_weapon', position: pos, actorId: ev.targetId }];
    }
    case EventKind.VehicleGunReloadStarted: {
      const pos = lookup(ev.targetId);
      return [{ key: 'weapon_reload', position: pos, actorId: ev.actorId }];
    }
    case EventKind.VehicleGunReloadFinished: {
      return [];
    }
    case EventKind.PlayerDowned: {
      const out: SoundTrigger[] = [];
      const headshot = (ev.param2 & 1) !== 0;
      if (isLocalActor) out.push({ key: 'kill', volume: 0.9 });
      if (isLocalTarget) {
        out.push({ key: 'player_downed' });
      } else {
        const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
        if (pos) out.push({ key: 'player_death', position: pos, actorId: ev.targetId, volume: 0.65 });
      }
      if (isLocalActor && headshot) out.push({ key: 'headshot', volume: 0.85 });
      return out;
    }
    case EventKind.PlayerRevived: {
      if (isLocalTarget) return [{ key: 'ui_confirm', volume: 0.6 }];
      if (isLocalActor) {
        const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId);
        return [{ key: 'medical_revive', position: pos, actorId: ev.targetId }];
      }
      return [];
    }
    case EventKind.BandageUsed: {
      const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId ?? ev.targetId);
      return isLocalActor
        ? [{ key: 'medical_bandage', position: pos, volume: 0.8 }]
        : pos
          ? [{ key: 'medical_bandage', position: pos, actorId: ev.actorId, volume: 0.6 }]
          : [];
    }
    case EventKind.MedicalHeal: {
      if (isLocalTarget || isLocalActor) return [{ key: 'medical_revive', volume: 0.55 }];
      return [];
    }
    case EventKind.MedicKitPlaced: {
      const pos = hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId);
      return [{ key: 'medical_kit', position: pos, actorId: ev.actorId }];
    }
    case EventKind.MedicKitRemoved: {
      if (!isLocalActor) return [];
      return [{ key: 'part_damaged', position: lookup(ev.actorId), volume: 0.5 }];
    }
    case EventKind.MedicalDenied: {
      return isLocalActor ? [{ key: 'ui_error', volume: 0.65 }] : [];
    }
    case EventKind.VehicleEntered: {
      if (!isLocalActor) return [];
      const pos = lookup(ev.actorId);
      return [{ key: 'weapon_switch', position: pos, volume: 0.35 }];
    }
    case EventKind.VehicleExited: {
      if (!isLocalActor) return [];
      const pos = lookup(ev.actorId);
      return [{ key: 'weapon_switch', position: pos, volume: 0.3 }];
    }
    case EventKind.VehicleSeatChanged: {
      return isLocalActor ? [{ key: 'weapon_switch', volume: 0.55 }] : [];
    }
    case EventKind.VehicleDamaged: {
      if (ev.text === 'collision') {
        return [{ key: 'vehicle_collision', position: lookup(ev.targetId), actorId: ev.actorId }];
      }
      return [{ key: 'part_damaged', position: lookup(ev.targetId), actorId: ev.actorId }];
    }
    case EventKind.VehicleDestroyed: {
      return [{ key: 'explosion', position: lookup(ev.targetId), actorId: ev.actorId, volume: 0.95 }];
    }
    case EventKind.VehicleDenied: {
      return isLocalActor ? [{ key: 'ui_error', volume: 0.6 }] : [];
    }
    case EventKind.CaptureProgress: {
      return [{ key: 'ui_capture', volume: 0.9 }];
    }
    case EventKind.MatchEnded: {
      const winner = ev.actorId;
      if (winner !== 0 && typeof ctx.localTeam === 'number' && ctx.localTeam !== 0) {
        return [{ key: winner === ctx.localTeam ? 'ui_victory' : 'ui_defeat' }];
      }
      return [{ key: 'ui_match_end' }];
    }
    case EventKind.RespawnDenied: {
      return [{ key: 'ui_error' }];
    }
    case EventKind.PlayerSpawned: {
      return isLocalActor ? [{ key: 'ui_confirm', volume: 0.55 }] : [];
    }
    case EventKind.PlaceablePlaced: {
      return [{ key: 'future_deployable_place', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.PlaceableDetonated:
    case EventKind.PlaceableTriggered: {
      return [{ key: 'explosion', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.PlaceableDestroyed: {
      return [{ key: 'part_destroyed', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.PlaceableDamaged:
    case EventKind.PlaceableRepairStarted:
    case EventKind.PlaceableRepairProgress:
    case EventKind.PlaceableRepairCompleted: {
      return [{ key: 'part_damaged', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.PlaceableDenied: {
      return isLocalActor ? [{ key: 'ui_error' }] : [];
    }
    case EventKind.ShieldState: {
      return isLocalActor ? [{ key: 'weapon_switch', volume: 0.6 }] : [];
    }
    case EventKind.ShieldBlocked: {
      return [{ key: 'bullet_impact_world', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.MeleeSwing: {
      return [{
        key: 'part_damaged',
        position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId),
        actorId: ev.actorId,
      }];
    }
    case EventKind.MeleeHit: {
      if (ev.text === 'player') {
        return isLocalActor ? [{ key: 'hit', volume: 0.9 }] : [];
      }
      return [{
        key: 'part_damaged',
        position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId),
        actorId: ev.actorId,
      }];
    }
    case EventKind.GrappleFired: {
      return [{
        key: 'weapon_switch',
        position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId),
        actorId: ev.actorId,
        volume: 0.7,
      }];
    }
    case EventKind.GrappleReleased: {
      return isLocalActor ? [{ key: 'land', volume: 0.5 }] : [];
    }
    case EventKind.AmmoKitPlaced: {
      return [{ key: 'future_deployable_place', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.AmmoKitResupplied: {
      return isLocalTarget ? [{ key: 'ui_confirm', volume: 0.6 }] : [];
    }
    case EventKind.AmmoKitRemoved: {
      return [{ key: 'part_damaged', position: eventPos(ev), actorId: ev.actorId }];
    }
    case EventKind.SpecialDenied: {
      return isLocalActor ? [{ key: 'ui_error', volume: 0.6 }] : [];
    }
    case EventKind.DroneDeployed: {
      return [{ key: 'ui_confirm', volume: 0.7, actorId: ev.actorId }];
    }
    case EventKind.DroneDetected: {
      return isLocalActor
        ? [{ key: 'future_marker_ping', volume: 0.8, position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.targetId) }]
        : [];
    }
    case EventKind.DroneDetonated: {
      return [{ key: 'explosion', position: hasEventPos(ev) ? eventPos(ev) : lookup(ev.actorId) }];
    }
    case EventKind.DroneRemoved: {
      return isLocalActor ? [{ key: 'weapon_switch', volume: 0.5 }] : [];
    }
    case EventKind.DroneDenied: {
      return isLocalActor ? [{ key: 'ui_error', volume: 0.6 }] : [];
    }
    default:
      return [];
  }
}

export type LocalSoundAction =
  | 'fire'
  | 'footstep'
  | 'sprint'
  | 'jump'
  | 'land'
  | 'reload'
  | 'dry_fire'
  | 'switch'
  | 'ads'
  | 'bandage'
  | 'revive'
  | 'medkit'
  | 'grenade_throw'
  | 'vehicle_horn'
  | 'vehicle_weapon';

export interface LocalSoundOptions {
  slot?: string;
  weaponNumericId?: number;
  position?: Vec3Position;
  volume?: number;
  actorId?: number;
  nowMs?: number;
}

export function mapLocalActionToTriggers(
  action: LocalSoundAction,
  options: LocalSoundOptions = {},
): SoundTrigger[] {
  const trigger = (key: string, volume?: number): SoundTrigger[] => [
    {
      key,
      position: options.position,
      volume,
      actorId: options.actorId,
      nowMs: options.nowMs,
    },
  ];
  switch (action) {
    case 'fire': {
      const key =
        options.slot && soundEventKeyForSlot(options.slot)
          ? soundEventKeyForSlot(options.slot)!
          : options.weaponNumericId !== undefined
            ? weaponFireEventKey(options.weaponNumericId)
            : 'weapon_fire_ar';
      return trigger(key, options.volume ?? 0.85);
    }
    case 'footstep':
      return trigger('footstep', options.volume);
    case 'sprint':
      return trigger('sprint', options.volume);
    case 'jump':
      return trigger('jump', options.volume);
    case 'land':
      return trigger('land', options.volume);
    case 'reload':
      return trigger('weapon_reload', options.volume);
    case 'dry_fire':
      return trigger('weapon_dry_fire', options.volume);
    case 'switch':
      return trigger('weapon_switch', options.volume);
    case 'ads':
      return trigger('weapon_ads', options.volume);
    case 'bandage':
      return trigger('medical_bandage', options.volume);
    case 'revive':
      return trigger('medical_revive', options.volume);
    case 'medkit':
      return trigger('medical_kit', options.volume);
    case 'grenade_throw':
      return trigger('grenade_throw', options.volume);
    case 'vehicle_horn':
      return trigger('vehicle_horn', options.volume);
    case 'vehicle_weapon':
      return trigger('vehicle_weapon', options.volume);
    default:
      return [];
  }
}

export interface SoundSink {
  play: (slotId: string, options?: PlayOptions) => PlayResult | void;
  /** Optional continuous loop support (#184); engine sink forwards to setLoop. */
  setLoop?: (loopId: string, slotId: string, options?: PlayOptions) => PlayResult | void;
  stopLoop?: (loopId: string) => void;
}

export interface SoundEventRouterOptions {
  sink: SoundSink;
  mappings?: Record<string, SoundEventMapping>;
  manifest?: Pick<AudioManifest, 'slots'>;
  now?: () => number;
  random?: () => number;
}

export interface SoundEventRouterDebug {
  attempted: number;
  played: number;
  throttled: number;
  merged: number;
  unknown: number;
  failed: number;
  lastTrigger: { key: string; slotId: string; played: boolean; time: number } | null;
  byKey: Record<string, { attempted: number; played: number; throttled: number; merged: number }>;
}

interface ThrottleRecord {
  time: number;
  position?: Vec3Position;
}

function distance3(a: Vec3Position, b: Vec3Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function defaultNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Routes mapped gameplay/UI events into the audio engine with random variant
 * selection, per-event throttling, spatial merge/coalescing and defensive
 * error handling. Keeps 256-player event floods bounded before hitting
 * WebAudio node creation.
 */
export class SoundEventRouter {
  private readonly sink: SoundSink;
  private readonly mappings: Record<string, SoundEventMapping>;
  private readonly slotIds: Set<string> | null;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly last = new Map<string, ThrottleRecord>();
  private lastTrigger: SoundEventRouterDebug['lastTrigger'] = null;
  private attempted = 0;
  private played = 0;
  private throttled = 0;
  private merged = 0;
  private unknown = 0;
  private failed = 0;
  private readonly byKey: SoundEventRouterDebug['byKey'] = {};

  constructor(options: SoundEventRouterOptions) {
    this.sink = options.sink;
    this.mappings = options.mappings ?? SOUND_EVENT_MAP;
    const manifest = options.manifest ?? defaultAudioManifest;
    this.slotIds = new Set(manifest.slots.map((slot) => slot.id));
    this.now = options.now ?? defaultNow;
    this.random = options.random ?? Math.random;
  }

  private bucket(key: string) {
    let b = this.byKey[key];
    if (!b) {
      b = { attempted: 0, played: 0, throttled: 0, merged: 0 };
      this.byKey[key] = b;
    }
    return b;
  }

  trigger(key: string, options: SoundTriggerOptions = {}): boolean {
    this.attempted += 1;
    const bucket = this.bucket(key);
    bucket.attempted += 1;
    const map = this.mappings[key];
    if (!map) {
      this.unknown += 1;
      return false;
    }
    const optionsNow = options.nowMs;
    const now = typeof optionsNow === 'number' ? optionsNow : this.now();
    const scopeKey =
      map.scope === 'actor' && options.actorId !== undefined
        ? `${key}:${options.actorId}`
        : key;
    const last = this.last.get(scopeKey);
    if (last) {
      const since = now - last.time;
      if (map.measure !== 'once' && since >= 0 && since < map.throttleMs) {
        this.throttled += 1;
        bucket.throttled += 1;
        this.lastTrigger = { key, slotId: map.variants[0] ?? '', played: false, time: now };
        return false;
      }
      if (
        map.mergeDistance &&
        map.mergeDistance > 0 &&
        last.position &&
        options.position &&
        since >= 0 &&
        since < Math.max(map.throttleMs * 4, 300) &&
        distance3(last.position, options.position) <= map.mergeDistance
      ) {
        this.merged += 1;
        bucket.merged += 1;
        this.lastTrigger = { key, slotId: map.variants[0] ?? '', played: false, time: now };
        return false;
      }
    }
    const variants = map.variants.filter((slotId) => !this.slotIds || this.slotIds.has(slotId));
    const list = variants.length > 0 ? variants : map.variants;
    if (list.length === 0) {
      this.unknown += 1;
      return false;
    }
    if (map.measure === 'once' && last) {
      this.throttled += 1;
      bucket.throttled += 1;
      return false;
    }
    const r = this.random();
    const clamped = Number.isFinite(r) ? Math.min(0.999999, Math.max(0, r)) : 0;
    const slotId = list[Math.floor(clamped * list.length)] ?? list[0];
    this.last.set(scopeKey, {
      time: now,
      position: options.position ? { ...options.position } : undefined,
    });
    const playOptions: PlayOptions = {};
    if (options.position) playOptions.position = { ...options.position };
    const volume = (map.volume ?? 1) * (options.volume ?? 1);
    if (volume !== 1) playOptions.volume = volume;
    const priority = options.priority ?? map.priority;
    if (priority !== undefined) playOptions.priority = priority;
    let played = true;
    try {
      const result = this.sink.play(slotId, playOptions);
      if (result && typeof result === 'object' && 'played' in result) {
        played = Boolean(result.played);
      }
    } catch {
      this.failed += 1;
      this.lastTrigger = { key, slotId, played: false, time: now };
      return false;
    }
    if (played) {
      this.played += 1;
      bucket.played += 1;
    } else {
      this.failed += 1;
    }
    this.lastTrigger = { key, slotId, played, time: now };
    return played;
  }

  /** Plays a direct slot referenced by combat effects (e.g. local fire). */
  triggerSlot(slotId: string, options: PlayOptions = {}): boolean {
    const key = soundEventKeyForSlot(slotId);
    if (key) {
      return this.trigger(key, {
        position: options.position,
        volume: options.volume,
        priority: options.priority,
      });
    }
    this.attempted += 1;
    try {
      const result = this.sink.play(slotId, options);
      const played = result ? Boolean(result.played) : true;
      if (played) this.played += 1;
      else this.failed += 1;
      this.lastTrigger = { key: slotId, slotId, played, time: this.now() };
      return played;
    } catch {
      this.failed += 1;
      return false;
    }
  }

  handleServerEvent(ev: Event, ctx: SoundEventContext = {}): boolean[] {
    const triggers = mapServerEventToSounds(ev, ctx);
    return triggers.map((trigger) => this.trigger(trigger.key, trigger));
  }

  handleLocalAction(action: LocalSoundAction, options: LocalSoundOptions = {}): boolean[] {
    const triggers = mapLocalActionToTriggers(action, options);
    return triggers.map((trigger) => this.trigger(trigger.key, trigger));
  }

  /** Start/update a continuous loop mapping (ambience/vehicle engine). */
  setLoop(key: string, options: PlayOptions = {}): boolean {
    const map = this.mappings[key];
    if (!map || map.variants.length === 0) {
      this.unknown += 1;
      return false;
    }
    const slotId = map.variants[0];
    try {
      const result = this.sink.setLoop?.(key, slotId, options);
      if (result && typeof result === 'object' && 'played' in result) {
        return Boolean(result.played);
      }
      return Boolean(this.sink.setLoop);
    } catch {
      this.failed += 1;
      return false;
    }
  }

  /** Stop a previously requested continuous loop. */
  stopLoop(key: string): void {
    try {
      this.sink.stopLoop?.(key);
    } catch {
      this.failed += 1;
    }
  }

  reset(): void {
    this.last.clear();
    this.attempted = 0;
    this.played = 0;
    this.throttled = 0;
    this.merged = 0;
    this.unknown = 0;
    this.failed = 0;
    this.lastTrigger = null;
    for (const key of Object.keys(this.byKey)) delete this.byKey[key];
  }

  getDebugState(): SoundEventRouterDebug {
    const byKey: SoundEventRouterDebug['byKey'] = {};
    for (const [key, value] of Object.entries(this.byKey)) byKey[key] = { ...value };
    return {
      attempted: this.attempted,
      played: this.played,
      throttled: this.throttled,
      merged: this.merged,
      unknown: this.unknown,
      failed: this.failed,
      lastTrigger: this.lastTrigger ? { ...this.lastTrigger } : null,
      byKey,
    };
  }
}

/**
 * Default sink used by game sessions: forwards to the engine debug API
 * exposed by AudioControls (window.__battlebitAudio) and never throws.
 */
export function createWindowAudioSink(): SoundSink {
  const api = () =>
    (
      globalThis as unknown as {
        __battlebitAudio?: {
          play?: (slot: string, opts?: PlayOptions) => PlayResult | void;
          setLoop?: (id: string, slot: string, opts?: PlayOptions) => PlayResult | void;
          stopLoop?: (id: string) => void;
        };
      }
    ).__battlebitAudio;
  return {
    play(slotId: string, options?: PlayOptions): PlayResult | void {
      try {
        return api()?.play?.(slotId, options);
      } catch {
        return undefined;
      }
    },
    setLoop(loopId: string, slotId: string, options?: PlayOptions): PlayResult | void {
      try {
        return api()?.setLoop?.(loopId, slotId, options);
      } catch {
        return undefined;
      }
    },
    stopLoop(loopId: string): void {
      try {
        api()?.stopLoop?.(loopId);
      } catch {
        // ignore debug API failures
      }
    },
  };
}

/** True when the default manifest exposes the slot and an asset URL exists. */
export function hasAudioAsset(slotId: string): boolean {
  return (
    defaultAudioManifest.slots.some((slot) => slot.id === slotId) &&
    Boolean(defaultAudioAssetUrls[slotId])
  );
}
