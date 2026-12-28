import { EventKind, type Event } from '../protocol';

export type FeedKind = 'kill' | 'capture' | 'match' | 'spawn' | 'denied' | 'squad' | 'beacon' | 'medical' | 'system';

export interface FeedEntry {
  id: number;
  kind: FeedKind;
  text: string;
  tick: number;
  actorId: number;
  targetId: number;
  weaponNumericId: number;
  headshot: boolean;
  team: number;
  important: boolean;
}

export interface FeedInput {
  kind: FeedKind;
  text: string;
  tick: number;
  actorId?: number;
  targetId?: number;
  weaponNumericId?: number;
  headshot?: boolean;
  team?: number;
  important?: boolean;
}

function teamLabel(team: number): string {
  if (team === 1) return '蓝队';
  if (team === 2) return '红队';
  return '中立';
}

function playerLabel(id: number): string {
  return id > 0 ? `玩家#${id}` : '未知玩家';
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case 'tickets_depleted':
      return '票数耗尽';
    case 'time_limit':
      return '时间到';
    case 'time_limit_tie':
      return '时间到平局';
    case 'overtime_tickets':
      return '加时决胜';
    case 'cooldown':
      return '重生冷却中';
    case 'spawn_locked':
      return '重生点被锁定';
    case 'invalid_spawn':
      return '无效重生点';
    case 'not_dead':
      return '未阵亡';
    case 'match_finished':
      return '对局已结束';
    case 'dead':
      return '已阵亡';
    case 'downed':
      return '倒地中';
    case 'not_downed':
      return '未倒地';
    case 'busy':
      return '正在执行其他医疗动作';
    case 'no_bandages':
      return '绷带耗尽';
    case 'full_health':
      return '生命已满';
    case 'invalid_action':
      return '无效医疗操作';
    case 'invalid_target':
      return '无效目标';
    case 'target_dead':
      return '目标已阵亡';
    case 'target_not_downed':
      return '目标未倒地';
    case 'out_of_range':
      return '距离过远';
    case 'no_target':
      return '附近没有可拖拽的倒地队友';
    case 'target_occupied':
      return '目标已被其他队友拖拽';
    case 'not_medic':
      return '仅医疗兵可使用医疗包';
    case 'kit_limit':
      return '治疗包数量已达上限';
    case 'member_dead':
      return '小队成员已阵亡';
    case 'member_downed':
      return '小队成员已倒地';
    case 'member_busy':
      return '小队成员正忙';
    case 'member_in_combat':
      return '小队成员正在交战';
    case 'beacon_destroyed':
      return '信标已被摧毁';
    case 'beacon_expired':
      return '信标已过期';
    case 'vehicle_unavailable':
      return '载具不可用';
    default:
      return reason || '未知原因';
  }
}

export function squadReasonLabel(reason: string): string {
  switch (reason) {
    case 'already_in_squad':
      return '你已在小队中，请先离队';
    case 'squad_not_found':
      return '小队不存在';
    case 'squad_full':
      return '小队已满员（最多 8 人）';
    case 'cross_team':
      return '不能加入其他队伍的小队';
    case 'not_in_squad':
      return '你当前不在小队中';
    case 'invalid_action':
      return '无效的小队操作';
    default:
      return reason || '未知原因';
  }
}

export function beaconReasonLabel(reason: string): string {
  switch (reason) {
    case 'not_in_squad':
      return '你当前不在小队中';
    case 'not_leader':
      return '仅小队队长可放置信标';
    case 'cooldown':
      return '信标冷却中';
    case 'beacon_exists':
      return '小队已有信标（同时仅 1 个）';
    case 'out_of_range':
      return '放置位置超出范围';
    case 'out_of_bounds':
      return '放置位置超出地图边界';
    case 'blocked':
      return '放置位置被障碍物阻挡';
    case 'invalid_position':
      return '无效的放置位置';
    case 'in_vehicle':
      return '载具内不可放置信标';
    case 'dead':
      return '已阵亡，无法放置信标';
    case 'downed':
      return '倒地状态无法放置信标';
    case 'invalid_action':
      return '无效的信标操作';
    case 'beacon_destroyed':
      return '信标已被摧毁';
    case 'beacon_expired':
      return '信标已过期';
    case 'beacon_not_owned':
      return '该信标不属于你的小队';
    case 'not_squad_member':
      return '该队员不在你的小队中';
    default:
      return reasonLabel(reason);
  }
}

export function eventToFeedEntry(event: Event, localPlayerId: number): Omit<FeedEntry, 'id'> | null {
  switch (event.kind) {
    case EventKind.PlayerDied: {
      const headshot = (event.param2 & 1) !== 0;
      const killer = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const victim = event.targetId === localPlayerId ? '你' : playerLabel(event.targetId);
      return {
        kind: 'kill',
        text: `${killer} 击杀了 ${victim}${headshot ? '（爆头）' : ''}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: event.param1,
        headshot,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.CaptureProgress: {
      const team = event.param1 || event.actorId;
      return {
        kind: 'capture',
        text: `${teamLabel(team)}占领了据点 ${event.text}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team,
        important: true,
      };
    }
    case EventKind.MatchEnded: {
      const winner = event.actorId;
      const result = winner === 0 ? '平局' : `${teamLabel(winner)}获胜`;
      return {
        kind: 'match',
        text: `对局结束：${result} · ${reasonLabel(event.text)}（蓝 ${event.param1} / 红 ${event.param2}）`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: winner,
        important: true,
      };
    }
    case EventKind.PlayerDowned: {
      const headshot = (event.param2 & 1) !== 0;
      const attacker = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const victim = event.targetId === localPlayerId ? '你' : playerLabel(event.targetId);
      return {
        kind: 'medical',
        text: `${attacker} 击倒了 ${victim}${headshot ? '（爆头）' : ''}，等待救援`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: event.param1,
        headshot,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.PlayerRevived: {
      const reviver = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const target = event.targetId === localPlayerId ? '你' : playerLabel(event.targetId);
      return {
        kind: 'medical',
        text: `${reviver} 救起了 ${target}（HP ${Math.round(event.value)}）`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.BandageUsed: {
      const user = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const target = event.targetId === localPlayerId ? '你' : playerLabel(event.targetId);
      return {
        kind: 'medical',
        text: event.actorId === event.targetId ? `${user} 使用绷带自疗 +${Math.round(event.value)}` : `${user} 为 ${target} 使用绷带`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.DragChanged: {
      const actor = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const target = event.targetId === localPlayerId ? '你' : playerLabel(event.targetId);
      return {
        kind: 'medical',
        text: event.param1 === 1 ? `${actor} 开始拖拽 ${target}` : `${actor} 停止了拖拽 ${target}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.MedicKitPlaced: {
      const actor = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      return {
        kind: 'medical',
        text: `${actor} 放置了治疗包 #${event.param1}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.MedicKitRemoved: {
      return {
        kind: 'medical',
        text: `治疗包 #${event.targetId} 已移除（${event.text}）`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: false,
      };
    }
    case EventKind.MedicalDenied: {
      return {
        kind: 'denied',
        text: `医疗操作被拒绝：${reasonLabel(event.text)}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.BeaconPlaced: {
      const who = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      return {
        kind: 'beacon',
        text: `${who} 放置了小队重生信标 ${event.text}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: event.param1,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.BeaconDamaged: {
      return {
        kind: 'beacon',
        text: `信标 ${event.text} 受损（HP ${event.param1}/${event.param2}）`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: false,
      };
    }
    case EventKind.BeaconDestroyed: {
      return {
        kind: 'beacon',
        text: `信标 ${event.text} 已被摧毁`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: event.param1,
        important: true,
      };
    }
    case EventKind.BeaconRemoved: {
      const reason = event.param2 === 1 ? '已过期' : event.param2 === 2 ? '小队解散' : '已移除';
      return {
        kind: 'beacon',
        text: `信标 ${event.text} ${reason}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: event.param1,
        important: false,
      };
    }
    case EventKind.BeaconDenied: {
      return {
        kind: 'denied',
        text: `信标放置被拒绝：${beaconReasonLabel(event.text)}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.RespawnDenied: {
      return {
        kind: 'denied',
        text: `重生被拒绝：${reasonLabel(event.text)}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: true,
      };
    }
    case EventKind.PlayerSpawned: {
      if (event.actorId !== localPlayerId) return null;
      return {
        kind: 'spawn',
        text: `已在 ${event.text || 'base'} 重生`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: false,
      };
    }
    case EventKind.SquadJoined: {
      const who = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      return {
        kind: 'squad',
        text: `${who} 加入了小队 ${event.text}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: event.param1,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.SquadLeft: {
      const who = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      const suffix = event.param2 === 1 ? '（小队解散）' : '';
      return {
        kind: 'squad',
        text: `${who} 离开了小队 ${event.text}${suffix}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId,
      };
    }
    case EventKind.SquadLeaderChanged: {
      const who = event.actorId === localPlayerId ? '你' : playerLabel(event.actorId);
      return {
        kind: 'squad',
        text: `${who} 成为小队 ${event.text} 队长`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: event.targetId,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: event.actorId === localPlayerId || event.targetId === localPlayerId,
      };
    }
    case EventKind.SquadRequestDenied: {
      return {
        kind: 'squad',
        text: `小队操作被拒绝：${squadReasonLabel(event.text)}`,
        tick: event.tick,
        actorId: event.actorId,
        targetId: 0,
        weaponNumericId: 0,
        headshot: false,
        team: 0,
        important: true,
      };
    }
    default:
      return null;
  }
}

/** Bounded ring of recent server events for the HUD kill feed/announcements. */
export class EventFeed {
  readonly max: number;
  private entries: FeedEntry[] = [];
  private nextId = 1;

  constructor(max = 8) {
    this.max = Math.max(1, Math.floor(max));
  }

  apply(event: Event, localPlayerId = 0): FeedEntry | null {
    const mapped = eventToFeedEntry(event, localPlayerId);
    if (!mapped) return null;
    return this.push(mapped);
  }

  push(input: Omit<FeedEntry, 'id'>): FeedEntry {
    const entry: FeedEntry = { ...input, id: this.nextId++ };
    this.entries.push(entry);
    if (this.entries.length > this.max) {
      this.entries = this.entries.slice(this.entries.length - this.max);
    }
    return entry;
  }

  getEntries(): FeedEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  reset(): void {
    this.entries = [];
    this.nextId = 1;
  }
}
