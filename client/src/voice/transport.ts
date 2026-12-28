import {
  decodeVoiceDatagram,
  decodeVoiceFrame,
  decodeVoiceWsMessage,
  encodeVoiceDatagram,
  encodeVoiceFrame,
  encodeVoiceWsMessage,
  type VoiceFrame,
} from '../protocol';

export type VoiceTransportKind = 'wt-datagram' | 'ws-fallback';

export interface VoiceTransportMeta {
  transport: VoiceTransportKind;
}

export type VoiceTransportHandler = (frame: VoiceFrame, meta: VoiceTransportMeta) => void;

export interface VoiceTransport {
  send(frame: VoiceFrame, transport?: VoiceTransportKind): void;
  onFrame(handler: VoiceTransportHandler): () => void;
  close(): void;
}

/**
 * In-process loopback hub shared by transports in the same page/session.
 * Frames always travel through the wire codec so tests exercise framing.
 */
export class VoiceLoopbackHub {
  private endpoints = new Set<(data: Uint8Array, meta: VoiceTransportMeta) => void>();

  add(endpoint: (data: Uint8Array, meta: VoiceTransportMeta) => void): () => void {
    this.endpoints.add(endpoint);
    return () => this.endpoints.delete(endpoint);
  }

  broadcast(sender: (data: Uint8Array, meta: VoiceTransportMeta) => void, data: Uint8Array, meta: VoiceTransportMeta, echo: boolean): void {
    for (const endpoint of this.endpoints) {
      if (!echo && endpoint === sender) continue;
      endpoint(data, meta);
    }
  }
}

const sharedLoopbackHub = new VoiceLoopbackHub();

export interface LoopbackTransportOptions {
  /** Deliver sent frames back to the same transport (self-listen local loopback). */
  echo?: boolean;
  transport?: VoiceTransportKind;
  hub?: VoiceLoopbackHub;
}

export class LoopbackVoiceTransport implements VoiceTransport {
  private readonly handlers = new Set<VoiceTransportHandler>();
  private readonly hub: VoiceLoopbackHub;
  private echo: boolean;
  private readonly kind: VoiceTransportKind;
  private readonly endpoint: (data: Uint8Array, meta: VoiceTransportMeta) => void;
  private readonly removeEndpoint: () => void;

  constructor(options: LoopbackTransportOptions = {}) {
    this.hub = options.hub ?? sharedLoopbackHub;
    this.echo = options.echo ?? false;
    this.kind = options.transport ?? 'wt-datagram';
    this.endpoint = (data, meta) => {
      try {
        const frame = meta.transport === 'ws-fallback' ? decodeVoiceWsMessage(data) : decodeVoiceDatagram(data);
        for (const handler of this.handlers) handler(frame, meta);
      } catch {
        // Malformed loopback datagram: drop like the network layer would.
      }
    };
    this.removeEndpoint = this.hub.add(this.endpoint);
  }

  send(frame: VoiceFrame, transport: VoiceTransportKind = this.kind): void {
    const data =
      transport === 'ws-fallback' ? encodeVoiceWsMessage(frame) : encodeVoiceDatagram(frame);
    const meta: VoiceTransportMeta = { transport };
    this.hub.broadcast(this.endpoint, data, meta, this.echo);
  }

  onFrame(handler: VoiceTransportHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  setEcho(echo: boolean): void {
    this.echo = echo;
  }

  setTransportKind(kind: VoiceTransportKind): void {
    (this as unknown as { kind: VoiceTransportKind }).kind = kind;
  }

  close(): void {
    this.handlers.clear();
    this.removeEndpoint();
  }
}

interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

interface BroadcastMessage {
  sourceId: string;
  transport: VoiceTransportKind;
  data: ArrayBuffer;
}

/**
 * Cross-tab / cross-window loopback transport (used until T40 wires the
 * gateway). Uses BroadcastChannel when available, else in-process hub.
 */
export class BroadcastChannelVoiceTransport implements VoiceTransport {
  private readonly handlers = new Set<VoiceTransportHandler>();
  private readonly id = Math.random().toString(36).slice(2);
  private readonly channel: BroadcastChannelLike | null;
  private readonly fallbackHub: VoiceLoopbackHub | null;
  private echo: boolean;
  private readonly kind: VoiceTransportKind;
  private readonly fallbackEndpoint: ((data: Uint8Array, meta: VoiceTransportMeta) => void) | null = null;
  private readonly removeFallback: (() => void) | null = null;

  constructor(options: { channelName?: string; echo?: boolean; transport?: VoiceTransportKind } = {}) {
    this.echo = options.echo ?? false;
    this.kind = options.transport ?? 'wt-datagram';
    const Ctor = (globalThis as unknown as { BroadcastChannel?: new (name: string) => BroadcastChannelLike })
      .BroadcastChannel;
    if (Ctor) {
      this.channel = new Ctor(options.channelName ?? 'battlebit.voice.loopback');
      this.channel.onmessage = (event) => this.handleWire(event.data as BroadcastMessage);
      this.fallbackHub = null;
    } else {
      this.channel = null;
      this.fallbackHub = sharedLoopbackHub;
      const handler = (data: Uint8Array, meta: VoiceTransportMeta) => {
        try {
          const frame =
            meta.transport === 'ws-fallback' ? decodeVoiceWsMessage(data) : decodeVoiceDatagram(data);
          for (const h of this.handlers) h(frame, meta);
        } catch {
          // Ignore malformed loopback frames.
        }
      };
      this.fallbackEndpoint = handler;
      this.removeFallback = sharedLoopbackHub.add(handler);
    }
  }

  private handleWire(message: BroadcastMessage | null): void {
    if (!message || message.sourceId === this.id) return;
    try {
      const bytes = new Uint8Array(message.data);
      const frame =
        message.transport === 'ws-fallback' ? decodeVoiceWsMessage(bytes) : decodeVoiceDatagram(bytes);
      const meta: VoiceTransportMeta = { transport: message.transport };
      for (const handler of this.handlers) handler(frame, meta);
    } catch {
      // Ignore malformed cross-tab messages.
    }
  }

  send(frame: VoiceFrame, transport: VoiceTransportKind = this.kind): void {
    const bytes = transport === 'ws-fallback' ? encodeVoiceWsMessage(frame) : encodeVoiceDatagram(frame);
    if (this.channel) {
      const copy = bytes.slice().buffer;
      this.channel.postMessage({
        sourceId: this.id,
        transport,
        data: copy,
      } satisfies BroadcastMessage);
      if (this.echo) {
        const meta: VoiceTransportMeta = { transport };
        const echoed = transport === 'ws-fallback' ? decodeVoiceWsMessage(bytes) : decodeVoiceDatagram(bytes);
        for (const handler of this.handlers) handler(echoed, meta);
      }
      return;
    }
    if (this.fallbackHub && this.fallbackEndpoint) {
      this.fallbackHub.broadcast(this.fallbackEndpoint, bytes, { transport }, this.echo);
    }
  }

  onFrame(handler: VoiceTransportHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  setEcho(echo: boolean): void {
    this.echo = echo;
  }

  setTransportKind(kind: VoiceTransportKind): void {
    (this as unknown as { kind: VoiceTransportKind }).kind = kind;
  }

  close(): void {
    this.handlers.clear();
    this.channel?.close();
    this.removeFallback?.();
  }
}

/**
 * Creates a default loopback transport: BroadcastChannel across tabs when
 * available, in-process otherwise.
 */
export function createLoopbackTransport(options: {
  echo?: boolean;
  transport?: VoiceTransportKind;
  channelName?: string;
} = {}): VoiceTransport {
  const Ctor = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
  if (typeof Ctor === 'function') {
    return new BroadcastChannelVoiceTransport(options);
  }
  return new LoopbackVoiceTransport({
    echo: options.echo ?? false,
    transport: options.transport,
  });
}

// ---- WebTransport datagram / WebSocket fallback helpers ----

export interface DatagramSenderLike {
  sendDatagram(data: Uint8Array): Promise<unknown> | void;
}

export function sendVoiceDatagram(sender: DatagramSenderLike, frame: VoiceFrame): Promise<unknown> | void {
  return sender.sendDatagram(encodeVoiceDatagram(frame));
}

export function receiveVoiceDatagram(data: Uint8Array): VoiceFrame {
  return decodeVoiceDatagram(data);
}

export interface WebSocketSenderLike {
  send(data: ArrayBuffer | Uint8Array): void;
}

/** WS fallback: one voice frame per binary WS message (same frame bytes + seq). */
export function sendVoiceOverWebSocket(ws: WebSocketSenderLike, frame: VoiceFrame): void {
  ws.send(encodeVoiceWsMessage(frame));
}

export function receiveVoiceFromWebSocket(data: ArrayBuffer | Uint8Array): VoiceFrame {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return decodeVoiceWsMessage(bytes);
}

/** Minimal gateway link abstraction implemented by GameSession (WS / WT). */
export interface VoiceGatewayLink {
  sendFrameBytes(data: Uint8Array, kind: VoiceTransportKind): boolean;
  onVoiceFrame(handler: (frame: VoiceFrame, kind: VoiceTransportKind) => void): () => void;
  isOpen(): boolean;
  kind(): VoiceTransportKind;
}

/**
 * VoiceTransport backed by a real game gateway session. Frames are sent as
 * one binary WS message (ws-fallback) or one datagram (wt-datagram) using the
 * exact protocol voice frame format; incoming frames are already decoded by
 * the gateway session and passed through.
 */
export class GatewayVoiceTransport implements VoiceTransport {
  private readonly handlers = new Set<VoiceTransportHandler>();
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor(private readonly link: VoiceGatewayLink) {
    this.unsubscribe = link.onVoiceFrame((frame, kind) => {
      if (this.closed) return;
      const meta: VoiceTransportMeta = { transport: kind };
      for (const handler of Array.from(this.handlers)) handler(frame, meta);
    });
  }

  getKind(): VoiceTransportKind {
    return this.link.kind();
  }

  send(frame: VoiceFrame, transport?: VoiceTransportKind): void {
    if (this.closed || !this.link.isOpen()) return;
    const kind = transport ?? this.link.kind();
    const bytes = kind === 'ws-fallback' ? encodeVoiceWsMessage(frame) : encodeVoiceDatagram(frame);
    this.link.sendFrameBytes(bytes, kind);
  }

  onFrame(handler: VoiceTransportHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.clear();
    this.unsubscribe();
  }
}

export { encodeVoiceFrame, decodeVoiceFrame };
