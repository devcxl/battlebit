import { MatchStatus, type MatchState } from '../protocol';
import type { CombatEffectsState } from '../combat/effects';
import { getWeaponByNumericId, type WeaponConfig } from '../combat/weapons';
import { resolveServerEffectiveWeapon } from '../combat/effective-stats';
import type { FeedEntry } from '../net/event-feed';
import type { GameSessionDebug } from '../net/game-client';
import { classColor, classShortLabel } from '../classes/loadout';

export const HUD_UPDATE_INTERVAL_MS = 100;

export function teamLabel(team: number): string {
  if (team === 1) return '蓝队';
  if (team === 2) return '红队';
  return '中立';
}

export function ownerLabel(owner: number): string {
  if (owner === 1) return '蓝方';
  if (owner === 2) return '红方';
  return '中立';
}

export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'tickets_depleted':
      return '票数耗尽';
    case 'time_limit':
      return '时间到，票数高者胜';
    case 'time_limit_tie':
      return '时间到，票数相同平局';
    case 'overtime_tickets':
      return '加时票数决胜';
    default:
      return reason || '—';
  }
}

export function formatTickets(v: number): string {
  return Number.isFinite(v) ? (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1)) : '—';
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export interface HudPoint {
  id: string;
  name: string;
  owner: number;
  ownerLabel: string;
  progress: number;
  progressPercent: number;
  progressTeam: number;
  progressTeamLabel: string;
  spawnLocked: boolean;
}

export interface CrosshairModel {
  visible: boolean;
  gapPx: number;
  lengthPx: number;
  color: string;
  hit: boolean;
  headshot: boolean;
  kill: boolean;
  damage: boolean;
  ads: boolean;
}

export interface HudVitals {
  health: number;
  maxHealth: number;
  healthPercent: number;
  armor: number;
  maxArmor: number;
  armorPercent: number;
  dead: boolean;
}

export interface HudWeapon {
  numericId: number;
  name: string;
  category: string;
  ammo: number;
  reserve: number;
  magazineSize: number;
  reloading: boolean;
  switching: boolean;
  ads: boolean;
}

export interface HudMatch {
  status: number;
  running: boolean;
  finished: boolean;
  blueTickets: string;
  redTickets: string;
  timer: string;
  timeRemainingMs: number;
  team: number;
  teamLabel: string;
  winner: number;
  resultText: string | null;
  reason: string;
  points: HudPoint[];
  dead: boolean;
  canRespawn: boolean;
  respawnSeconds: string;
  raw: MatchState;
}

export interface HudClassInfo {
  id: string;
  label: string;
  color: string;
  isCaptain: boolean;
  bandages: number;
  applied: boolean;
}

export interface HudModel {
  vitals: HudVitals;
  weapon: HudWeapon;
  classInfo: HudClassInfo | null;
  match: HudMatch | null;
  kills: number;
  deaths: number;
  score: number;
  crosshair: CrosshairModel;
  hitText: string;
  feed: FeedEntry[];
  announcement: FeedEntry | null;
  updateIntervalMs: number;
}

function clampPercent(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

export function buildCrosshair(combat: CombatEffectsState, weapon?: WeaponConfig): CrosshairModel {
  const hud = combat.hud;
  const ads = hud.ads;
  const spread = weapon ? (ads ? weapon.spread.ads : weapon.spread.hip) : 0.01;
  const gapPx = Math.round((ads ? 5 : 11) + spread * 500);
  const hit = combat.hitMarker > 0;
  const kill = hit && combat.hitKilled;
  const color = kill ? '#ff4d4d' : hit && combat.hitHeadshot ? '#ffb347' : hit ? '#ffffff' : '#d1e7ff';
  return {
    visible: !hud.dead,
    gapPx,
    lengthPx: ads ? 7 : 9,
    color,
    hit,
    headshot: combat.hitHeadshot,
    kill,
    damage: combat.damageFlash > 0,
    ads,
  };
}

export function buildMatchModel(match: MatchState | null): HudMatch | null {
  if (!match) return null;
  const finished = match.status === MatchStatus.Finished;
  const points: HudPoint[] = match.points.map((p) => ({
    id: p.id,
    name: p.name,
    owner: p.owner,
    ownerLabel: ownerLabel(p.owner),
    progress: p.progress,
    progressPercent: clampPercent(p.progress * 100),
    progressTeam: p.progressTeam,
    progressTeamLabel: teamLabel(p.progressTeam),
    spawnLocked: p.spawnLocked,
  }));
  return {
    status: match.status,
    running: match.status === MatchStatus.Running,
    finished,
    blueTickets: formatTickets(match.blueTickets),
    redTickets: formatTickets(match.redTickets),
    timer: finished ? '0:00' : formatClock(match.timeRemainingMs),
    timeRemainingMs: match.timeRemainingMs,
    team: match.team,
    teamLabel: teamLabel(match.team),
    winner: match.winner,
    resultText: finished
      ? `结果：${match.winner === 0 ? '平局' : `${teamLabel(match.winner)}获胜`} · 原因：${reasonLabel(match.reason)}`
      : null,
    reason: match.reason,
    points,
    dead: match.dead,
    canRespawn: match.canRespawn,
    respawnSeconds: (match.respawnRemainingMs / 1000).toFixed(1),
    raw: match,
  };
}

/**
 * Pure HUD view-model mapping. All volatile fields come from the 10Hz-throttled
 * GameSessionDebug (snapshot + server events) and MatchState; no values are
 * computed from local ballistics or client-side world simulation.
 */
export function buildHudModel(debug: GameSessionDebug | null): HudModel | null {
  if (!debug) return null;
  const combat = debug.combat;
  const hud = combat.hud;
  const baseWeaponConfig = getWeaponByNumericId(hud.weaponNumericId);
  const weaponConfig = baseWeaponConfig
    ? resolveServerEffectiveWeapon(debug.loadout, baseWeaponConfig)
    : undefined;
  const weapon: HudWeapon = {
    numericId: hud.weaponNumericId,
    name: weaponConfig?.name ?? (hud.weaponNumericId ? `#${hud.weaponNumericId}` : '—'),
    category: weaponConfig?.category ?? '',
    ammo: hud.ammo,
    reserve: hud.reserve,
    magazineSize: weaponConfig?.magazineSize ?? 0,
    reloading: hud.reloading,
    switching: hud.switching,
    ads: hud.ads,
  };
  const health = Math.max(0, hud.health);
  const armor = Math.max(0, hud.armor);
  const maxHealth = debug.loadout?.maxHealth && debug.loadout.maxHealth > 0 ? debug.loadout.maxHealth : 100;
  const maxArmor = debug.loadout && debug.loadout.maxArmor > 0 ? debug.loadout.maxArmor : 100;
  const classInfo: HudClassInfo | null = debug.loadout
    ? {
        id: debug.loadout.classId,
        label: classShortLabel(debug.loadout.classId),
        color: classColor(debug.loadout.classId),
        isCaptain: Boolean(debug.loadout.isCaptain),
        bandages: debug.loadout.bandages,
        applied: Boolean(debug.loadout.applied),
      }
    : null;
  const crosshair = buildCrosshair(combat, weaponConfig);
  if (debug.medical?.downed) {
    crosshair.visible = false;
  }
  const match = buildMatchModel(debug.match);
  const feed = debug.feed ?? [];
  const important = [...feed].reverse().find((e) => e.important) ?? null;
  const hitText =
    combat.hitMarker > 0
      ? combat.hitKilled
        ? '击杀!'
        : combat.hitHeadshot
          ? '爆头命中!'
          : '命中!'
      : combat.damageFlash > 0
        ? '受伤!'
        : '—';
  return {
    vitals: {
      health,
      maxHealth,
      healthPercent: clampPercent((health / maxHealth) * 100),
      armor,
      maxArmor,
      armorPercent: clampPercent((armor / maxArmor) * 100),
      dead: hud.dead,
    },
    weapon,
    classInfo,
    match,
    kills: hud.kills,
    deaths: hud.deaths,
    score: hud.kills * 100,
    crosshair,
    hitText,
    feed,
    announcement: important,
    updateIntervalMs: HUD_UPDATE_INTERVAL_MS,
  };
}
