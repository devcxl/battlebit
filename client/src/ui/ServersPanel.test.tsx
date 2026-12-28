import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ServersPanel } from './ServersPanel';
import {
  EventKind,
  ErrorCode,
  PROTOCOL_VERSION,
  decodeHandshake,
  encodeEvent,
  encodeHandshakeAck,
} from '../protocol';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  url: string;
  binaryType = 'blob';
  readyState = 0;
  sent: ArrayBuffer[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  mode: 'assigned' | 'queued';

  constructor(url: string) {
    this.url = url;
    this.mode = FakeWebSocket.nextMode;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }

  static nextMode: 'assigned' | 'queued' = 'assigned';

  send(data: ArrayBuffer | Uint8Array) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.sent.push(bytes.slice().buffer);
    if (this.sent.length !== 1) return;
    const req = decodeHandshake(bytes);
    if (this.mode === 'queued') {
      const ack = encodeHandshakeAck({
        accepted: true,
        errorCode: ErrorCode.OK,
        protocolVersion: PROTOCOL_VERSION,
        message: 'queued',
        serverTimeMs: 1,
        roomId: '',
        queued: true,
        queuePosition: 2,
      });
      queueMicrotask(() => this.onmessage?.({ data: ack.buffer } as MessageEvent));
    } else {
      const ack = encodeHandshakeAck({
        accepted: true,
        errorCode: ErrorCode.OK,
        protocolVersion: PROTOCOL_VERSION,
        message: 'ok',
        serverTimeMs: 1,
        roomId: req.roomId || 'room-1',
        queued: false,
        queuePosition: 0,
      });
      queueMicrotask(() => this.onmessage?.({ data: ack.buffer } as MessageEvent));
    }
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

describe('ServersPanel', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    FakeWebSocket.nextMode = 'assigned';
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(servers: unknown[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/servers') return jsonResponse({ servers });
        if (url === '/api/auth/refresh') {
          return jsonResponse({
            accessToken: 'tok',
            tokenType: 'Bearer',
            expiresIn: 900,
            user: { id: '1', nickname: 'N', preferredClass: '' },
          });
        }
        return jsonResponse({ error: 'not found' }, 404);
      }),
    );
  }

  const openServer = {
    id: 'room-1',
    map: 'training-400m',
    mode: 'conquest',
    players: 4,
    maxPlayers: 32,
    status: 'open',
    queue: 0,
  };
  const fullServer = {
    id: 'room-2',
    map: 'training-400m',
    mode: 'conquest',
    players: 32,
    maxPlayers: 32,
    status: 'full',
    queue: 2,
  };

  it('renders server list and joins an open room', async () => {
    stubFetch([openServer, fullServer]);
    render(<ServersPanel />);
    await waitFor(() => expect(screen.getByTestId('server-list')).toBeInTheDocument());
    expect(screen.getByTestId('server-room-1-count')).toHaveTextContent('人数 4 / 32');
    expect(screen.getByTestId('server-room-1-status')).toHaveTextContent('开放');
    expect(screen.getByTestId('server-room-2-status')).toHaveTextContent('满员');

    fireEvent.click(screen.getByTestId('join-room-1'));
    await waitFor(() => expect(screen.getByTestId('join-joined')).toHaveTextContent('已加入服务器 room-1'));
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toContain('/ws');
    const req = decodeHandshake(new Uint8Array(ws.sent[0]));
    expect(req.roomId).toBe('room-1');
    expect(req.accessToken).toBe('tok');
  });

  it('offers quick join when the room list is empty', async () => {
    stubFetch([]);
    render(<ServersPanel />);
    await waitFor(() => expect(screen.getByTestId('servers-empty')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('join-auto'));
    await waitFor(() => expect(screen.getByTestId('join-joined')).toHaveTextContent('room-1'));
    const req = decodeHandshake(new Uint8Array(FakeWebSocket.instances[0].sent[0]));
    expect(req.roomId).toBe('');
  });

  it('shows queued status and promotes on RoomAssigned event', async () => {
    FakeWebSocket.nextMode = 'queued';
    stubFetch([fullServer]);
    render(<ServersPanel />);
    await waitFor(() => expect(screen.getByTestId('server-room-2')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('join-room-2'));
    await waitFor(() => expect(screen.getByTestId('join-queued')).toHaveTextContent('排队中（第 2 位）'));

    const ws = FakeWebSocket.instances[0];
    const ev = encodeEvent({
      kind: EventKind.RoomAssigned,
      tick: 0,
      actorId: 1,
      targetId: 0,
      text: 'room-2',
      param1: 0,
      param2: 0,
      value: 0,
    });
    ws.onmessage?.({ data: ev.buffer } as MessageEvent);
    await waitFor(() => expect(screen.getByTestId('join-joined')).toHaveTextContent('已加入服务器 room-2'));
  });
});
