import type { SquadMember, SquadState, SquadSummary } from '../protocol';
import { squadReasonLabel } from '../net/event-feed';
import type { GameSessionDebug } from '../net/game-client';
import { classShortLabel } from '../classes/loadout';
import { teamLabel } from './hud-model';

export function classLabel(classId: string): string {
  if (!classId) return '通用兵';
  return classShortLabel(classId);
}

export interface HudSquadMember {
  playerId: number;
  name: string;
  leader: boolean;
  alive: boolean;
  downed: boolean;
  status: 'alive' | 'downed' | 'dead';
  statusText: string;
  health: number;
  classId: string;
  classLabel: string;
  distanceMeters: number | null;
  distanceText: string;
  positionText: string;
  yaw: number;
  isSelf: boolean;
}

export interface HudSquadSummary {
  id: string;
  team: number;
  leaderId: number;
  memberCount: number;
  maxMembers: number;
  full: boolean;
  joinDisabled: boolean;
  joinLabel: string;
}

export interface HudSquadModel {
  inSquad: boolean;
  squadId: string;
  leaderId: number;
  team: number;
  teamLabel: string;
  members: HudSquadMember[];
  squads: HudSquadSummary[];
  maxMembers: number;
  canCreate: boolean;
  canLeave: boolean;
  canJoin: boolean;
  deniedText: string | null;
  raw: SquadState;
}

function fmtCoord(v: number): string {
  return Number.isFinite(v) ? v.toFixed(1) : '—';
}

function memberStatus(member: SquadMember): { status: HudSquadMember['status']; text: string } {
  if (member.downed) return { status: 'downed', text: '倒地' };
  if (member.alive) return { status: 'alive', text: '存活' };
  return { status: 'dead', text: '死亡' };
}

export function buildSquadModel(debug: GameSessionDebug | null): HudSquadModel | null {
  const state = debug?.squad ?? null;
  if (!state) return null;
  const localId = debug?.playerId ?? 0;
  const localPos = debug?.displayedPos ?? debug?.authoritativePos ?? null;
  const inSquad = state.squadId !== '';
  const members: HudSquadMember[] = state.members.map((m) => {
    const st = memberStatus(m);
    let distance: number | null = null;
    if (localPos) {
      distance = Math.hypot(m.posX - localPos.x, m.posZ - localPos.z);
    }
    return {
      playerId: m.playerId,
      name: `玩家#${m.playerId}`,
      leader: m.leader,
      alive: m.alive,
      downed: m.downed,
      status: st.status,
      statusText: st.text,
      health: m.health,
      classId: m.classId,
      classLabel: classLabel(m.classId),
      distanceMeters: distance,
      distanceText: distance === null ? '—' : `${Math.round(distance)}m`,
      positionText: `(${fmtCoord(m.posX)}, ${fmtCoord(m.posY)}, ${fmtCoord(m.posZ)})`,
      yaw: m.yaw,
      isSelf: m.playerId === localId,
    };
  });
  const squads: HudSquadSummary[] = state.squads.map((s: SquadSummary) => {
    const joinDisabled = inSquad || s.full;
    return {
      id: s.id,
      team: s.team,
      leaderId: s.leaderId,
      memberCount: s.memberCount,
      maxMembers: s.maxMembers,
      full: s.full,
      joinDisabled,
      joinLabel: s.full ? '已满' : inSquad ? '需先离队' : '加入',
    };
  });
  const maxMembers = state.squads[0]?.maxMembers ?? 8;
  const denied = debug?.squadDenied;
  return {
    inSquad,
    squadId: state.squadId,
    leaderId: state.leaderId,
    team: state.team,
    teamLabel: teamLabel(state.team),
    members,
    squads,
    maxMembers,
    canCreate: !inSquad,
    canLeave: inSquad,
    canJoin: !inSquad,
    deniedText: denied ? squadReasonLabel(denied.reason) : null,
    raw: state,
  };
}
