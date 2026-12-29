import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ServersPanel } from './ServersPanel';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('ServersPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(servers: unknown[], fail = false) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/servers') {
          if (fail) return jsonResponse({ error: 'servers_down' }, 500);
          return jsonResponse({ servers });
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

  it('renders the server list and delegates join to the single room join callback', async () => {
    stubFetch([openServer, fullServer]);
    const onJoinRoom = vi.fn();
    render(<ServersPanel onJoinRoom={onJoinRoom} />);
    await waitFor(() => expect(screen.getByTestId('server-list')).toBeInTheDocument());
    expect(screen.getByTestId('server-room-1-count')).toHaveTextContent('人数 4 / 32');
    expect(screen.getByTestId('server-room-1-status')).toHaveTextContent('开放');
    expect(screen.getByTestId('server-room-2-status')).toHaveTextContent('满员');

    fireEvent.click(screen.getByTestId('join-room-1'));
    expect(onJoinRoom).toHaveBeenCalledWith('room-1');
    fireEvent.click(screen.getByTestId('join-room-2'));
    expect(onJoinRoom).toHaveBeenCalledWith('room-2');
    expect(screen.getByTestId('join-room-2')).toHaveTextContent('排队');
    // 未下发 bots 字段的旧服务端不渲染 Bot 计数。
    expect(screen.queryByTestId('server-room-1-bots')).not.toBeInTheDocument();
  });

  it('shows Bot count when provided (training room / bot-filled official room)', async () => {
    stubFetch([{ ...openServer, id: 'training', map: 'training-400m', maxPlayers: 8, bots: 3 }]);
    render(<ServersPanel onJoinRoom={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('server-training')).toBeInTheDocument());
    expect(screen.getByTestId('server-training-bots')).toHaveTextContent('AI 补位 3');
  });

  it('shows an empty-state hint without a duplicate quick-join button', async () => {
    stubFetch([]);
    render(<ServersPanel onJoinRoom={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('servers-empty')).toBeInTheDocument());
    expect(screen.getByTestId('servers-empty')).toHaveTextContent('快速加入');
    expect(screen.queryByTestId('join-auto')).not.toBeInTheDocument();
  });

  it('disables join actions while connecting or when the room is already active', async () => {
    stubFetch([openServer, fullServer]);
    render(<ServersPanel onJoinRoom={vi.fn()} busy activeRoomId="room-1" />);
    await waitFor(() => expect(screen.getByTestId('join-room-1')).toBeInTheDocument());
    expect(screen.getByTestId('join-room-1')).toBeDisabled();
    expect(screen.getByTestId('join-room-2')).toBeDisabled();
  });

  it('surfaces server list errors', async () => {
    stubFetch([], true);
    render(<ServersPanel onJoinRoom={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('servers-error')).toBeInTheDocument());
  });
});
