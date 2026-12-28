import { useEffect, useState } from 'react';
import { VoiceChannel } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';
import {
  getActiveVoiceClient,
  getActiveVoiceStatus,
  subscribeVoiceBridge,
  togglePlayerMute,
} from './gateway-bridge';
import type { VoiceStatus } from './VoiceClient';

/** Subscribe to the active VoiceClient status with a light poll for expiry. */
export function useVoiceStatus(): VoiceStatus | null {
  const [status, setStatus] = useState<VoiceStatus | null>(() => getActiveVoiceStatus());
  useEffect(() => {
    let current = getActiveVoiceClient();
    let unsubClient: (() => void) | null = null;
    const refresh = () => {
      const active = getActiveVoiceClient();
      if (active !== current) {
        current = active;
        unsubClient?.();
        unsubClient = active?.subscribe(() => setStatus(active.getStatus())) ?? null;
      }
      setStatus(active?.getStatus() ?? null);
    };
    refresh();
    const unsubBridge = subscribeVoiceBridge(refresh);
    const timer = setInterval(refresh, 400);
    return () => {
      clearInterval(timer);
      unsubBridge();
      unsubClient?.();
    };
  }, []);
  return status;
}

export interface VoiceSocialHudProps {
  debug: GameSessionDebug | null;
}

/**
 * HUD / scoreboard voice indicator: lists active speakers with channel and
 * lets the player locally mute any seen/squad player (persisted settings).
 */
export function VoiceSocialHud({ debug }: VoiceSocialHudProps) {
  const status = useVoiceStatus();
  if (!status) return null;
  const active = status.activeSpeakers;
  const activeIds = new Set(active.map((s) => s.speakerId));
  const muted = new Set(status.settings.mutedPlayers.map((id) => Number(id)).filter((id) => Number.isFinite(id)));
  const ids = new Set<number>();
  for (const sp of active) ids.add(sp.speakerId);
  for (const id of muted) ids.add(id);
  for (const member of debug?.squad?.members ?? []) ids.add(member.playerId);
  const roster = Array.from(ids).sort((a, b) => a - b);
  const localId = debug?.playerId ?? 0;

  return (
    <div className="voice-social-hud" data-testid="voice-social-hud">
      <h3>语音 / 说话指示</h3>
      {status.transmitting && (
        <p className="hint" data-testid="hud-voice-self-speaking">
          🔊 你正在说话（{status.activeChannel === VoiceChannel.Squad ? '小队' : '空间'}）
        </p>
      )}
      <ul data-testid="hud-voice-speaking">
        {active.length === 0 ? (
          <li className="hint" data-testid="hud-voice-no-speakers">
            无人说话
          </li>
        ) : (
          active.map((sp) => (
            <li
              key={`${sp.speakerId}:${sp.channel}`}
              data-testid={`hud-voice-speaking-${sp.speakerId}`}
              data-channel={sp.channel === VoiceChannel.Squad ? 'squad' : 'spatial'}
            >
              🔊 玩家#{sp.speakerId} · {sp.channel === VoiceChannel.Squad ? '小队' : '空间'}
            </li>
          ))
        )}
      </ul>
      {roster.length > 0 && (
        <ul data-testid="hud-voice-roster">
          {roster.map((id) => {
            const isMuted = muted.has(id);
            const speaking = activeIds.has(id);
            return (
              <li
                key={id}
                data-testid={`hud-voice-player-${id}`}
                data-muted={isMuted ? 'true' : 'false'}
                data-speaking={speaking ? 'true' : 'false'}
              >
                <span>
                  {speaking ? '🔊 ' : ''}玩家#{id}
                  {id === localId ? '（你）' : ''}
                </span>
                <button
                  type="button"
                  className="btn secondary"
                  data-testid={`hud-voice-mute-${id}`}
                  onClick={() => togglePlayerMute(id, !isMuted)}
                >
                  {isMuted ? '取消静音' : '静音'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {status.micPermission === 'denied' && (
        <p className="hint" data-testid="hud-voice-listen-only">
          仅收听（麦克风不可用）
        </p>
      )}
      {!status.voiceSupported && (
        <p className="hint" data-testid="hud-voice-unsupported">
          浏览器不支持 WebCodecs Opus，语音已禁用
        </p>
      )}
    </div>
  );
}
