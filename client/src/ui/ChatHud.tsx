import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatChannel } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';
import { buildChatModel, chatChannelLabel, CHAT_MAX_LENGTH } from './social-model';

export interface ChatHudProps {
  debug: GameSessionDebug | null;
  onSend?: (channel: number, text: string) => void;
}

const CHANNELS: Array<{ value: number; key: string }> = [
  { value: ChatChannel.All, key: 'all' },
  { value: ChatChannel.Team, key: 'team' },
  { value: ChatChannel.Squad, key: 'squad' },
];

/**
 * 文字聊天 HUD（All/Team/Squad 三频道）：数据来自 10Hz 节流的会话调试快照，
 * 不订阅高频网络帧；发送/错误均由服务器权威校验。
 */
export function ChatHud({ debug, onSend }: ChatHudProps) {
  const [channel, setChannel] = useState<number>(ChatChannel.All);
  const [input, setInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const model = useMemo(() => buildChatModel(debug), [debug]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [model.messages.length]);

  const send = () => {
    const trimmed = input.trim();
    if (!trimmed) {
      setLocalError('消息不能为空');
      return;
    }
    setLocalError(null);
    onSend?.(channel, trimmed);
    setInput('');
  };

  const errorText = localError ?? model.rejectedText;
  return (
    <div className="social-panel chat-hud" data-testid="chat-hud">
      <h3>文字聊天</h3>
      <div className="chat-channels" role="tablist">
        {CHANNELS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={channel === c.value}
            className={`btn secondary${channel === c.value ? ' active' : ''}`}
            data-testid={`chat-channel-${c.key}`}
            onClick={() => {
              setChannel(c.value);
              setLocalError(null);
            }}
          >
            {chatChannelLabel(c.value)}
          </button>
        ))}
      </div>
      <ul className="chat-messages" data-testid="chat-messages" ref={listRef}>
        {model.messages.length === 0 ? (
          <li className="muted" data-testid="chat-empty">
            暂无消息
          </li>
        ) : (
          model.messages.map((m) => (
            <li
              key={`${m.index}-${m.timestampMs}`}
              data-testid={`chat-message-${m.index}`}
              data-channel={m.channel}
              data-owner=""
              className={m.isSelf ? 'self' : ''}
            >
              <span className="chat-channel-tag" data-testid={`chat-message-channel-${m.index}`}>
                [{m.channelLabel}]
              </span>{' '}
              <strong>{m.senderLabel}</strong>
              <span className="chat-time"> {m.timeText}</span>
              <span className="chat-text">：{m.text}</span>
            </li>
          ))
        )}
      </ul>
      {errorText && (
        <p className="error" role="alert" data-testid="chat-error">
          {errorText}
        </p>
      )}
      <div className="chat-input-row">
        <input
          type="text"
          value={input}
          placeholder={`输入消息（${chatChannelLabel(channel)}频道，最多 ${CHAT_MAX_LENGTH} 字）`}
          aria-label="聊天消息"
          data-testid="chat-input"
          onChange={(e) => {
            setInput(e.target.value);
            setLocalError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              send();
            }
          }}
        />
        <button type="button" className="btn secondary" data-testid="chat-send" onClick={send}>
          发送
        </button>
      </div>
    </div>
  );
}
