import {
  EventKind,
  ErrorCode,
  MessageType,
  PROTOCOL_VERSION,
  decodeErrorMessage,
  decodeEvent,
  decodeHandshakeAck,
  encodeHandshake,
  messageTypeOf,
  type HandshakeAck,
} from '../protocol';
import type { PlayerLoadout } from '../classes/loadout';

export interface GatewayCallbacks {
  onJoined?: (roomId: string) => void;
  onQueued?: (position: number) => void;
  onError?: (message: string) => void;
  onClose?: () => void;
}

export function gatewayErrorMessage(code: ErrorCode, message: string): string {
  switch (code) {
    case ErrorCode.RoomNotFound:
      return '房间不存在或已回收';
    case ErrorCode.AuthenticationFailed:
      return '登录已失效，请重新登录';
    case ErrorCode.ProtocolVersionMismatch:
      return '客户端协议版本不匹配，请刷新页面';
    case ErrorCode.ServerFull:
      return '服务器已满';
    case ErrorCode.InvalidLoadout:
      return `配装不合法：${message || '请检查兵种武器池'}`;
    default:
      return message || '连接失败';
  }
}

function sendBytes(ws: WebSocket, bytes: Uint8Array): void {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  ws.send(copy);
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

/**
 * Minimal browser WebSocket gateway client (the reliable /ws fallback).
 * Performs the first-frame Handshake carrying the EdDSA access token and
 * optional room id, then tracks RoomAssigned events and answers heartbeats.
 */
export class GatewayClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;

  connect(
    url: string,
    accessToken: string,
    roomId: string,
    callbacks: GatewayCallbacks = {},
    loadout?: PlayerLoadout,
  ): Promise<HandshakeAck> {
    return new Promise<HandshakeAck>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('连接超时'));
        this.close();
      }, 5000);

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      ws.onopen = () => {
        const frame = encodeHandshake({
          version: PROTOCOL_VERSION,
          accessToken,
          clientVersion: 'web-0.2.0',
          capabilities: 0,
          nonce: 0,
          roomId,
          classId: loadout?.classId ?? '',
          primary: loadout?.primary ?? '',
          secondary: loadout?.secondary ?? '',
          gadget: loadout?.gadget ?? '',
          armor: loadout?.armor ?? '',
          attachments: loadout?.attachments ?? '',
        });
        sendBytes(ws, frame);
      };

      ws.onerror = () => {
        if (!settled) {
          fail(new Error('无法连接游戏网关'));
        }
      };

      ws.onclose = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error('连接已关闭'));
          return;
        }
        const intentional = this.closedByUser || this.ws !== ws;
        if (this.ws === ws) this.ws = null;
        if (!intentional) callbacks.onClose?.();
      };

      ws.onmessage = (event: MessageEvent) => {
        const bytes = toBytes(event.data);
        if (!bytes) return;
        if (bytes.length === 0) {
          // Server heartbeat: reply with an empty heartbeat frame.
          if (ws.readyState === WebSocket.OPEN) ws.send(new ArrayBuffer(0));
          return;
        }
        const type = messageTypeOf(bytes);
        if (!settled) {
          if (type !== MessageType.HandshakeAck) {
            return;
          }
          let ack: HandshakeAck;
          try {
            ack = decodeHandshakeAck(bytes);
          } catch {
            fail(new Error('握手应答解析失败'));
            return;
          }
          settled = true;
          clearTimeout(timer);
          if (!ack.accepted) {
            const message = gatewayErrorMessage(ack.errorCode, ack.message);
            this.closedByUser = true;
            ws.close();
            reject(new Error(message));
            return;
          }
          if (ack.queued) {
            callbacks.onQueued?.(ack.queuePosition);
          } else if (ack.roomId) {
            callbacks.onJoined?.(ack.roomId);
          }
          resolve(ack);
          return;
        }
        if (type === MessageType.Event) {
          try {
            const ev = decodeEvent(bytes);
            if (ev.kind === EventKind.RoomAssigned) {
              callbacks.onJoined?.(ev.text);
            }
          } catch {
            // Ignore malformed events.
          }
          return;
        }
        if (type === MessageType.Error) {
          try {
            const em = decodeErrorMessage(bytes);
            callbacks.onError?.(gatewayErrorMessage(em.code, em.message));
          } catch {
            callbacks.onError?.('游戏网关错误');
          }
        }
      };
    });
  }

  close(): void {
    this.closedByUser = true;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}
