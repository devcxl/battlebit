import { MatchStatus, type MatchState } from '../protocol';
import type { CombatEffectsState } from '../combat/effects';
import { getWeaponByNumericId, type WeaponConfig } from '../combat/weapons';
import { resolveServerEffectiveWeapon } from '../combat/effective-stats';
import type { FeedEntry } from '../net/event-feed';
import type { GameSessionDebug } from '../net/game-client';
import { classColor, classShortLabel } from '../classes/loadout';

export const HUD_UPDATE_INTERVAL_MS = 33;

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
  posX: number;
  posZ: number;
  radius: number;
}

export interface HudObjectiveDirection {
  pointId: string;
  pointName: string;
  ownerLabel: string;
  distanceMeters: number;
  distanceText: string;
  /** 顺时针相对玩家朝向的角度：0 正前，+90 正右，±180 后方。 */
  angleDeg: number;
  /** 兼容旧字段：目标 + 归属 + 距离。 */
  text: string;
  /** 推荐目标当前占点进度（0–100）。 */
  progressPercent: number;
  progressText: string;
  capturing: boolean;
  insideRadius: boolean;
  teamOwned: boolean;
  /** 玩家“接下来做什么”的自解释动作建议。 */
  nextAction: string;
  /** 目标是否由玩家手动切换选中。 */
  selected: boolean;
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
  /** 受击来源方向（0 正前，+90 正右）；无则为 null。 */
  damageAngleDeg: number | null;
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
  reloadProgress: number;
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
  objectiveDirection: HudObjectiveDirection | null;
  updateIntervalMs: number;
}

export interface HudDisclosure {
  medical: boolean;
  squad: boolean;
  beacon: boolean;
}

/**
 * 场景化渐进披露规则（纯函数，便于单测）：
 * - 医疗：医疗兵、倒地/阵亡、正在拖拽/救援/治疗或存在治疗包时才显示；
 * - 小队/信标：仅服务器给出对应权威状态时显示。
 */
export function buildHudDisclosure(debug: GameSessionDebug | null): HudDisclosure {
  if (!debug) return { medical: false, squad: false, beacon: false };
  const medical = debug.medical ?? null;
  const classId = debug.loadout?.classId ?? '';
  const medicalActive = Boolean(
    medical &&
      (medical.downed ||
        medical.dead ||
        medical.draggingTargetId !== 0 ||
        medical.draggedBy !== 0 ||
        medical.beingRevivedBy !== 0 ||
        medical.action !== 0 ||
        medical.medicKitActive ||
        medical.kits.length > 0),
  );
  return {
    medical: classId === 'medic' || medicalActive,
    squad: Boolean(debug.squad),
    beacon: Boolean(debug.beacons),
  };
}

export function buildObjectiveDirection(
  debug: GameSessionDebug,
  match: HudMatch | null,
  selectedPointId?: string | null,
): HudObjectiveDirection | null {
  if (!match || match.points.length === 0) return null;
  const pos = debug.displayedPos ?? debug.authoritativePos ?? debug.predictedPos;
  if (!pos) return null;
  const selectedPoint = selectedPointId
    ? match.points.find((p) => p.id === selectedPointId) ?? null
    : null;
  const candidates = match.points.filter((p) => p.owner !== match.team);
  const pool = candidates.length > 0 ? candidates : match.points;
  let best = selectedPoint ?? pool[0];
  let bestDist = Math.hypot(best.posX - pos.x, best.posZ - pos.z);
  if (!selectedPoint) {
    for (const point of pool.slice(1)) {
      const dist = Math.hypot(point.posX - pos.x, point.posZ - pos.z);
      if (dist < bestDist) {
        best = point;
        bestDist = dist;
      }
    }
  }
  const dx = best.posX - pos.x;
  const dz = best.posZ - pos.z;
  const yaw = debug.predictedYaw ?? 0;
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const angleDeg = (Math.atan2(dx * rightX + dz * rightZ, dx * forwardX + dz * forwardZ) * 180) / Math.PI;
  const rounded = Math.round(bestDist);
  const progressPercent = clampPercent(best.progress * 100);
  const capturing = best.progressTeam === match.team && best.progress > 0.01;
  const insideRadius = bestDist <= (best.radius > 0 ? best.radius : 20);
  const teamOwned = best.owner === match.team;
  let nextAction: string;
  if (match.finished) {
    nextAction = '对局已结束，可离开或重看新手引导';
  } else if (match.dead) {
    nextAction = `重生后前往 ${best.id} 并占领`;
  } else if (insideRadius) {
    if (capturing) nextAction = `留在圈内占领 ${best.id}（${progressPercent.toFixed(0)}%）`;
    else if (teamOwned) nextAction = `已控制 ${best.id} · 留在圈内守点`;
    else nextAction = `留在圈内占领 ${best.id}`;
  } else if (capturing) {
    nextAction = `继续前往 ${best.id} 并留在圈内（${progressPercent.toFixed(0)}%）`;
  } else if (teamOwned) {
    nextAction = `已控制 ${best.id} · 守住或切换下个目标`;
  } else {
    nextAction = `前往 ${best.id} 并占领`;
  }
  const progressText = `${best.id} 进度 ${progressPercent.toFixed(0)}%${
    capturing ? `（${best.progressTeamLabel}占领中）` : ''
  }`;
  return {
    pointId: best.id,
    pointName: best.name || best.id,
    ownerLabel: best.ownerLabel,
    distanceMeters: bestDist,
    distanceText: bestDist < 1 ? '已到达' : `${rounded} m`,
    angleDeg,
    text:
      bestDist < 1
        ? `目标 ${best.id}（${best.ownerLabel}）· 已到达`
        : `目标 ${best.id}（${best.ownerLabel}）· ${rounded} m`,
    progressPercent,
    progressText,
    capturing,
    insideRadius,
    teamOwned,
    nextAction,
    selected: Boolean(selectedPoint),
  };
}

function clampPercent(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

export function buildCrosshair(combat: CombatEffectsState, weapon?: WeaponConfig): CrosshairModel {
  const hud = combat.hud;
  const feel = combat.feel;
  const ads = feel?.ads ?? hud.ads;
  const spread = feel
    ? feel.spreadRad
    : weapon
      ? ads
        ? weapon.spread.ads
        : weapon.spread.hip
      : 0.01;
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
    damageAngleDeg:
      combat.damageDirection && combat.damageDirection.ttl > 0
        ? combat.damageDirection.angleDeg
        : null,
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
    posX: p.posX,
    posZ: p.posZ,
    radius: p.radius,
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
export function buildHudModel(
  debug: GameSessionDebug | null,
  options: { selectedObjectiveId?: string | null } = {},
): HudModel | null {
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
    reloadProgress: Math.max(0, Math.min(1, combat.reloadProgress ?? 0)),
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
  const objectiveDirection = buildObjectiveDirection(debug, match, options.selectedObjectiveId);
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
    objectiveDirection,
    updateIntervalMs: HUD_UPDATE_INTERVAL_MS,
  };
}
