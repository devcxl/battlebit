import { fireEvent, render, screen } from '@testing-library/react';
import { ChatHud } from './ChatHud';
import { buildChatModel, chatReasonLabel } from './social-model';
import { ChatChannel, type ChatMessage } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';

function debug(overrides: Partial<GameSessionDebug> = {}): GameSessionDebug {
  return {
    status: 'connected',
    error: null,
    url: 'ws://test',
    playerId: 1,
    serverTick: 100,
    lastProcessedSeq: 1,
    nextSeq: 2,
    pendingInputs: 0,
    predictedPos: { x: 0, y: 0, z: 0 },
    displayedPos: { x: 0, y: 0, z: 0 },
    authoritativePos: { x: 0, y: 0, z: 0 },
    predictedYaw: 0,
    grounded: true,
    latencyMs: 10,
    entities: 1,
    corrections: 0,
    lastCorrection: 0,
    combat: {
      recoilPitch: 0,
      recoilYaw: 0,
      muzzleFlash: 0,
      hitMarker: 0,
      hitHeadshot: false,
      hitKilled: false,
      damageFlash: 0,
      tracers: [],
      decalCapacity: 0,
      decalActive: 0,
      decalSpawned: 0,
      decalReuses: 0,
      hud: {
        health: 100,
        armor: 0,
        dead: false,
        ammo: 30,
        reserve: 120,
        weaponNumericId: 1,
        reloading: false,
        switching: false,
        ads: false,
        kills: 0,
        deaths: 0,
      },
    },
    match: null,
    squad: null,
    feed: [],
    roomId: 'room-1',
    chatMessages: [],
    chatRejected: null,
    markers: null,
    markerRejected: null,
    ...overrides,
  };
}

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    tick: 10,
    channel: ChatChannel.All,
    senderId: 2,
    text: 'hello',
    team: 1,
    squadId: '',
    timestampMs: 1704067200000,
    ...overrides,
  };
}

describe('ChatHud', () => {
  it('switches All/Team/Squad channels and sends on the selected channel', () => {
    const onSend = vi.fn();
    render(<ChatHud debug={debug()} onSend={onSend} />);
    expect(screen.getByTestId('chat-hud')).toBeInTheDocument();
    expect(screen.getByTestId('chat-empty')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chat-channel-team'));
    expect(screen.getByTestId('chat-channel-team')).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: '  team hi  ' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    expect(onSend).toHaveBeenLastCalledWith(ChatChannel.Team, 'team hi');
    expect(screen.getByTestId('chat-input')).toHaveValue('');

    fireEvent.click(screen.getByTestId('chat-channel-squad'));
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'squad hi' } });
    fireEvent.keyDown(screen.getByTestId('chat-input'), { key: 'Enter' });
    expect(onSend).toHaveBeenLastCalledWith(ChatChannel.Squad, 'squad hi');

    fireEvent.click(screen.getByTestId('chat-channel-all'));
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'all hi' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    expect(onSend).toHaveBeenLastCalledWith(ChatChannel.All, 'all hi');
  });

  it('renders messages with channel/sender/time and local validation error', () => {
    render(
      <ChatHud
        debug={debug({
          chatMessages: [
            msg({ channel: ChatChannel.All, senderId: 2, text: 'from teammate' }),
            msg({ channel: ChatChannel.Squad, senderId: 1, text: 'my squad msg' }),
          ],
        })}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByTestId('chat-message-0')).toHaveTextContent('[全部]');
    expect(screen.getByTestId('chat-message-0')).toHaveTextContent('玩家#2');
    expect(screen.getByTestId('chat-message-0')).toHaveTextContent('from teammate');
    expect(screen.getByTestId('chat-message-1')).toHaveTextContent('[小队]');
    expect(screen.getByTestId('chat-message-1')).toHaveTextContent('你');
    expect(screen.getByTestId('chat-message-1')).toHaveTextContent('my squad msg');

    fireEvent.click(screen.getByTestId('chat-send'));
    expect(screen.getByTestId('chat-error')).toHaveTextContent('消息不能为空');
  });

  it('shows server rejection (rate limit / too long) and maps reasons', () => {
    const { rerender } = render(
      <ChatHud debug={debug({ chatRejected: { reason: 'rate_limited', channel: 0, tick: 5 } })} />,
    );
    expect(screen.getByTestId('chat-error')).toHaveTextContent('发送过快');
    rerender(
      <ChatHud debug={debug({ chatRejected: { reason: 'too_long', channel: 0, tick: 5 } })} />,
    );
    expect(screen.getByTestId('chat-error')).toHaveTextContent('消息过长');
    rerender(
      <ChatHud debug={debug({ chatRejected: { reason: 'not_in_squad', channel: 2, tick: 5 } })} />,
    );
    expect(screen.getByTestId('chat-error')).toHaveTextContent('未加入小队');
    expect(chatReasonLabel('unknown_reason')).toBe('unknown_reason');
  });

  it('builds chat model with bounded message view data', () => {
    const model = buildChatModel(
      debug({
        chatMessages: [msg({ senderId: 1, channel: ChatChannel.Team, text: 'self' })],
        chatRejected: { reason: 'control_chars', channel: 0, tick: 1 },
      }),
    );
    expect(model.messages).toHaveLength(1);
    expect(model.messages[0]).toMatchObject({ channelLabel: '队伍', senderLabel: '你', text: 'self', isSelf: true });
    expect(model.rejectedText).toContain('控制字符');
  });
});
