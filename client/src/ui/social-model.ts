import {
  ChatChannel,
  MarkerScope,
  MarkerType,
  type ChatMessage,
  type Marker,
} from '../protocol';
import type { GameSessionDebug } from '../net/game-client';
import { STORAGE_KEYS } from '../state/storage';

export const CHAT_MAX_LENGTH = 200;
export const MARKER_SHORTCUT_STORAGE_KEY = STORAGE_KEYS.markerShortcut;
export const DEFAULT_MARKER_SHORTCUT = 'KeyZ';

export function chatChannelLabel(channel: number): string {
  switch (channel) {
    case ChatChannel.All:
      return '全部';
    case ChatChannel.Team:
      return '队伍';
    case ChatChannel.Squad:
      return '小队';
    default:
      return '未知';
  }
}

export function chatReasonLabel(reason: string): string {
  switch (reason) {
    case 'rate_limited':
      return '发送过快，请稍后再试（限流）';
    case 'too_long':
      return `消息过长（最多 ${CHAT_MAX_LENGTH} 字）`;
    case 'empty':
      return '消息不能为空';
    case 'control_chars':
      return '消息包含非法控制字符';
    case 'invalid_utf8':
      return '消息编码非法';
    case 'not_in_squad':
      return '未加入小队，无法发送小队聊天';
    case 'invalid_channel':
      return '无效的聊天频道';
    case 'no_team':
      return '尚未分配队伍';
    default:
      return reason || '发送失败';
  }
}

export function markerTypeLabel(type: number): string {
  switch (type) {
    case MarkerType.Enemy:
      return '敌情';
    case MarkerType.Location:
      return '地点';
    case MarkerType.Attack:
      return '进攻';
    case MarkerType.Defend:
      return '防守';
    default:
      return '标记';
  }
}

export function markerScopeLabel(scope: number): string {
  return scope === MarkerScope.Squad ? '小队' : '队伍';
}

export function markerReasonLabel(reason: string): string {
  switch (reason) {
    case 'dead':
      return '阵亡时无法放置标记';
    case 'cooldown':
      return '标记冷却中，请稍后再试';
    case 'invalid_scope':
      return '无效的标记范围';
    case 'invalid_type':
      return '无效的标记类型';
    case 'invalid_position':
      return '标记位置非法';
    case 'out_of_range':
      return '标记距离过远';
    case 'not_in_squad':
      return '未加入小队，无法放置小队标记';
    case 'marker_limit':
      return '标记数量已达上限';
    case 'not_found':
      return '标记不存在或已过期';
    case 'not_owner':
      return '只能删除自己的标记';
    case 'invalid_action':
      return '无效的标记操作';
    default:
      return reason || '标记请求失败';
  }
}

function formatClock(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '--:--';
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export interface HudChatMessage {
  index: number;
  channel: number;
  channelLabel: string;
  senderId: number;
  senderLabel: string;
  team: number;
  squadId: string;
  text: string;
  timeText: string;
  timestampMs: number;
  isSelf: boolean;
}

export interface HudChatModel {
  messages: HudChatMessage[];
  rejectedText: string | null;
  maxLength: number;
}

export function buildChatModel(debug: GameSessionDebug | null): HudChatModel {
  const localId = debug?.playerId ?? 0;
  const messages: HudChatMessage[] = (debug?.chatMessages ?? []).map((msg: ChatMessage, index) => ({
    index,
    channel: msg.channel,
    channelLabel: chatChannelLabel(msg.channel),
    senderId: msg.senderId,
    senderLabel: msg.senderId === localId ? '你' : `玩家#${msg.senderId}`,
    team: msg.team,
    squadId: msg.squadId,
    text: msg.text,
    timeText: formatClock(msg.timestampMs),
    timestampMs: msg.timestampMs,
    isSelf: msg.senderId === localId,
  }));
  const rejected = debug?.chatRejected ?? null;
  return {
    messages,
    rejectedText: rejected ? chatReasonLabel(rejected.reason) : null,
    maxLength: CHAT_MAX_LENGTH,
  };
}

export interface HudMarker {
  id: number;
  ownerId: number;
  ownerLabel: string;
  team: number;
  squadId: string;
  type: number;
  typeLabel: string;
  scope: number;
  scopeLabel: string;
  pos: { x: number; y: number; z: number };
  yaw: number;
  distanceMeters: number | null;
  distanceText: string;
  remainingSeconds: number;
  remainingText: string;
  canDelete: boolean;
  isSelf: boolean;
  bonus: boolean;
}

export interface HudMarkerModel {
  inSquad: boolean;
  markers: HudMarker[];
  rejectedText: string | null;
  serverTick: number;
}

function markerRemainingSeconds(marker: Marker, serverTick: number): number {
  const ticks = Math.max(0, marker.expireTick - serverTick);
  return Math.ceil(ticks / 60);
}

export function buildMarkerModel(debug: GameSessionDebug | null): HudMarkerModel {
  const localId = debug?.playerId ?? 0;
  const localPos = debug?.displayedPos ?? debug?.authoritativePos ?? null;
  const state = debug?.markers ?? null;
  const serverTick = state?.tick ?? 0;
  const inSquad = Boolean(debug?.squad?.squadId);
  const markers: HudMarker[] = (state?.markers ?? [])
    .filter((m) => m.expireTick > serverTick)
    .map((m) => {
      let distance: number | null = null;
      if (localPos) {
        distance = Math.hypot(m.posX - localPos.x, m.posZ - localPos.z);
      }
      const remainingSeconds = markerRemainingSeconds(m, serverTick);
      return {
        id: m.id,
        ownerId: m.ownerId,
        ownerLabel: m.ownerId === localId ? '你' : `玩家#${m.ownerId}`,
        team: m.team,
        squadId: m.squadId,
        type: m.type,
        typeLabel: markerTypeLabel(m.type),
        scope: m.scope,
        scopeLabel: markerScopeLabel(m.scope),
        pos: { x: m.posX, y: m.posY, z: m.posZ },
        yaw: m.yaw,
        distanceMeters: distance,
        distanceText: distance === null ? '—' : `${Math.round(distance)}m`,
        remainingSeconds,
        remainingText: `${remainingSeconds}s`,
        canDelete: m.ownerId === localId,
        isSelf: m.ownerId === localId,
        bonus: Boolean(m.bonus),
      };
    });
  const rejected = debug?.markerRejected ?? null;
  return {
    inSquad,
    markers,
    rejectedText: rejected ? markerReasonLabel(rejected.reason) : null,
    serverTick,
  };
}

export function loadMarkerShortcut(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(MARKER_SHORTCUT_STORAGE_KEY);
      if (saved) return saved;
    }
  } catch {
    // localStorage may be unavailable (private mode/SSR).
  }
  return DEFAULT_MARKER_SHORTCUT;
}

export function saveMarkerShortcut(code: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MARKER_SHORTCUT_STORAGE_KEY, code);
    }
  } catch {
    // Ignore persistence failures.
  }
}

export function shortcutLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  switch (code) {
    case 'MiddleMouse':
      return '鼠标中键';
    default:
      return code;
  }
}
