import { useCallback, useEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import { VoiceChannel } from '../protocol';
import { VoiceClient, type VoiceClientDeps, type VoiceStatus } from './VoiceClient';
import { loadDefaultRnnoise } from './rnnoise';
import { listAudioInputs, type AudioInputDevice } from './devices';
import { registerVoiceClient, unregisterVoiceClient } from './gateway-bridge';
import type { VoiceTransportKind } from './transport';
import { PTT_KEYS_EVENT } from '../input/settings';

export interface VoiceDebugApi {
  getDebugState(): VoiceStatus;
  probe(): Promise<boolean>;
  enable(): Promise<void>;
  disable(): Promise<void>;
  setRnnoiseEnabled(enabled: boolean): Promise<void>;
  pressPTT(channel: VoiceChannel | 'spatial' | 'squad'): boolean;
  releasePTT(channel?: VoiceChannel): void;
  setEcho(echo: boolean): void;
  tick(nowMs?: number): void;
  setMutedPlayer(playerId: string | number, muted: boolean): void;
  setPTTKeys(spatialKey: string, squadKey: string): void;
  setVolumes(patch: { masterVolume?: number; spatialVolume?: number; squadVolume?: number }): void;
  setEnabled(enabled: boolean): Promise<void>;
  setInputDevice(deviceId: string): Promise<void>;
  setAgc(enabled: boolean): Promise<void>;
  setInputGain(value: number): void;
  setTransportKind(kind: VoiceTransportKind): void;
  setSelfSpeakerId(id: number): void;
}

export function createDefaultVoiceDeps(): VoiceClientDeps {
  return {
    rnnoiseLoader: () => {
      const flag = (globalThis as unknown as { __battlebitForceRnnoiseFailure?: boolean })
        .__battlebitForceRnnoiseFailure;
      if (flag) return Promise.reject(new Error('simulated RNNoise failure'));
      return loadDefaultRnnoise();
    },
  };
}

export function createVoiceClient(deps: VoiceClientDeps = {}): VoiceClient {
  return new VoiceClient({ ...createDefaultVoiceDeps(), ...deps });
}

function lifecycleLabel(status: VoiceStatus): string {
  switch (status.lifecycle) {
    case 'idle':
      return '未初始化';
    case 'probing':
      return '检测 WebCodecs 支持…';
    case 'unsupported':
      return '语音已禁用（浏览器不支持 WebCodecs Opus）';
    case 'disabled':
      return status.settings.enabled ? '语音可用，点击启用' : '语音已关闭';
    case 'requesting-mic':
      return '请求麦克风权限…';
    case 'listening-only':
      return '仅收听（麦克风不可用）';
    case 'ready':
      return status.transmitting ? '正在说话' : '语音就绪';
    case 'error':
      return '语音不可用';
  }
}

function noiseLabel(status: VoiceStatus): string {
  if (status.rnnoiseActive) return 'RNNoise';
  if (status.rnnoiseFailed) return '原生降噪（RNNoise 回退）';
  if (status.lifecycle === 'listening-only') return '无输入';
  return status.micSettings?.noiseSuppression === false ? '原生降噪（未生效）' : '原生降噪';
}

function formatKey(code: string): string {
  return code.startsWith('Key') ? code.slice(3) : code;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    // Checkboxes/buttons keep focus after toggling; PTT keys must still work.
    return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(type);
  }
  return false;
}

function notifyVoiceDuck(active: boolean): void {
  try {
    const api = (
      globalThis as unknown as {
        __battlebitAudio?: { setVoiceActivity?: (value: boolean) => void };
      }
    ).__battlebitAudio;
    api?.setVoiceActivity?.(active);
  } catch {
    // Audio mixer unavailable: voice still works.
  }
}

export interface VoicePanelProps {
  client?: VoiceClient;
  deps?: VoiceClientDeps;
  exposeDebugApi?: boolean;
}

export function VoicePanel({ client: injectedClient, deps, exposeDebugApi = true }: VoicePanelProps) {
  const [client] = useState(() => injectedClient ?? createVoiceClient(deps));
  const [status, setStatus] = useState<VoiceStatus>(() => client.getStatus());
  const [busy, setBusy] = useState(false);
  const [echo, setEchoState] = useState(false);
  const [capturingKey, setCapturingKey] = useState<'spatial' | 'squad' | null>(null);
  const capturingKeyRef = useRef<'spatial' | 'squad' | null>(null);
  capturingKeyRef.current = capturingKey;
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);

  useEffect(() => {
    let active = true;
    registerVoiceClient(client);
    const applyStatus = (next: VoiceStatus) => {
      if (!active) return;
      setStatus(next);
      notifyVoiceDuck(next.transmitting || next.activeSpeakers.length > 0);
    };
    const unsubscribe = client.subscribe(applyStatus);
    applyStatus(client.getStatus());
    if (exposeDebugApi) {
      const api: VoiceDebugApi = {
        getDebugState: () => client.getStatus(),
        probe: () => client.probe(),
        enable: () => client.enable(),
        disable: () => client.disable(),
        setRnnoiseEnabled: (enabled) => client.setRnnoiseEnabled(enabled),
        pressPTT: (channel) => {
          const value =
            channel === 'spatial'
              ? VoiceChannel.Spatial
              : channel === 'squad'
                ? VoiceChannel.Squad
                : channel;
          return client.pressPTT(value);
        },
        releasePTT: (channel) => client.releasePTT(channel),
        setEcho: (value) => {
          setEchoState(value);
          client.setEcho(value);
        },
        tick: (nowMs) => client.tick(nowMs),
        setMutedPlayer: (playerId, muted) => client.setMutedPlayer(playerId, muted),
        setPTTKeys: (spatialKey, squadKey) => client.setPTTKeys(spatialKey, squadKey),
        setVolumes: (patch) => client.setVolumes(patch),
        setEnabled: (enabled) => client.setEnabled(enabled),
        setInputDevice: (deviceId) => client.setInputDevice(deviceId),
        setAgc: (enabled) => client.setAgc(enabled),
        setInputGain: (value) => client.setInputGain(value),
        setTransportKind: (kind) => client.setTransportKind(kind),
        setSelfSpeakerId: (id) => client.setSelfSpeakerId(id),
      };
      (window as unknown as { __battlebitVoice?: VoiceDebugApi }).__battlebitVoice = api;
    }
    void client.probe();
    return () => {
      active = false;
      unsubscribe();
      notifyVoiceDuck(false);
      unregisterVoiceClient(client);
      if (exposeDebugApi) {
        const target = window as unknown as { __battlebitVoice?: VoiceDebugApi };
        delete target.__battlebitVoice;
      }
      void client.dispose();
    };
  }, [client, exposeDebugApi]);

  useEffect(() => {
    let active = true;
    const load = () => {
      void listAudioInputs().then((list) => {
        if (active) setDevices(list);
      });
    };
    load();
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', load);
      return () => {
        active = false;
        navigator.mediaDevices.removeEventListener('devicechange', load);
      };
    }
    return () => {
      active = false;
    };
  }, []);

  // Refresh speaking indicators while someone is active so they expire after
  // the silence timeout even without new frames arriving.
  useEffect(() => {
    if (status.activeSpeakers.length === 0) return;
    const handle = setInterval(() => {
      const next = client.getStatus();
      setStatus(next);
      notifyVoiceDuck(next.transmitting || next.activeSpeakers.length > 0);
    }, 400);
    return () => clearInterval(handle);
  }, [client, status.activeSpeakers.length]);

  // Speaking / transport changes also update ducking when the local PTT state flips.
  useEffect(() => {
    notifyVoiceDuck(status.transmitting || status.activeSpeakers.length > 0);
  }, [status.transmitting, status.activeSpeakers.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const capture = capturingKeyRef.current;
      if (capture) {
        event.preventDefault();
        const settings = client.getStatus().settings;
        if (capture === 'spatial') client.setPTTKeys(event.code, settings.pttSquadKey);
        else client.setPTTKeys(settings.pttSpatialKey, event.code);
        setCapturingKey(null);
        return;
      }
      if (event.repeat) return;
      if (client.handleKeyDown(event.code)) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      client.handleKeyUp(event.code);
    };
    const onPttKeys = (event: Event) => {
      const detail = (event as CustomEvent<{ spatial?: string; squad?: string }>).detail;
      if (detail?.spatial && detail?.squad) {
        client.setPTTKeys(detail.spatial, detail.squad);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener(PTT_KEYS_EVENT, onPttKeys);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener(PTT_KEYS_EVENT, onPttKeys);
    };
  }, [client]);

  const handleEnable = useCallback(async () => {
    setBusy(true);
    try {
      await client.enable();
    } finally {
      setBusy(false);
      setStatus(client.getStatus());
    }
  }, [client]);

  const handleDisable = useCallback(async () => {
    setBusy(true);
    try {
      await client.disable();
    } finally {
      setBusy(false);
      setStatus(client.getStatus());
    }
  }, [client]);

  const holdPTT = (channel: VoiceChannel) => (event: MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => {
    event.preventDefault();
    client.pressPTT(channel);
  };
  const releasePTT = (channel: VoiceChannel) => () => {
    client.releasePTT(channel);
  };

  const unsupported = status.lifecycle === 'unsupported';
  const micSettings = status.micSettings;

  return (
    <div className="voice-panel" data-testid="voice-panel">
      <h2>语音</h2>
      <p className="muted" data-testid="voice-status" data-lifecycle={status.lifecycle}>
        {lifecycleLabel(status)}
        {status.message ? ` · ${status.message}` : ''}
      </p>
      {unsupported && (
        <p className="error" role="alert" data-testid="voice-unsupported">
          {status.codecReason ?? '当前浏览器不支持 WebCodecs Opus，语音已禁用'}
        </p>
      )}
      {(status.transportNotice || status.transportKind === 'ws-fallback') && (
        <p className="hint" role="status" data-testid="voice-reconnect-hint">
          {status.transportNotice ??
            '当前使用 WebSocket 回退语音链路（弱网或重连时可能短暂断续，会自动恢复）'}
        </p>
      )}
      <p className="hint" data-testid="voice-ptt-status" data-transmitting={status.transmitting ? 'true' : 'false'}>
        {status.transmitting
          ? `🔊 正在发送${status.activeChannel === VoiceChannel.Squad ? '小队' : '空间'}语音`
          : `按住 ${formatKey(status.settings.pttSpatialKey)} 空间语音或 ${formatKey(status.settings.pttSquadKey)} 小队语音说话（可在“游戏设置”中重绑定）`}
      </p>
      {devices.length === 0 && (
        <p className="hint" data-testid="voice-no-device">
          未检测到麦克风设备：可仅收听语音；接入设备后点“刷新设备”，或在“游戏设置”中确认权限。
        </p>
      )}
      <div className="voice-controls">
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-enable"
          disabled={busy || unsupported}
          onClick={handleEnable}
        >
          {status.lifecycle === 'disabled' || status.lifecycle === 'unsupported'
            ? '启用语音'
            : '重新授权麦克风'}
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-disable"
          disabled={busy || unsupported || status.lifecycle === 'disabled'}
          onClick={handleDisable}
        >
          关闭语音
        </button>
        <label>
          <input
            type="checkbox"
            data-testid="voice-rnnoise"
            checked={status.rnnoiseEnabled}
            onChange={(e) => void client.setRnnoiseEnabled(e.target.checked)}
          />
          RNNoise 降噪
        </label>
        <label>
          <input
            type="checkbox"
            data-testid="voice-loopback-echo"
            checked={echo}
            onChange={(e) => {
              setEchoState(e.target.checked);
              client.setEcho(e.target.checked);
            }}
          />
          本地回环自听
        </label>
      </div>
      <div className="voice-controls">
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-ptt-spatial"
          disabled={status.lifecycle !== 'ready'}
          onMouseDown={holdPTT(VoiceChannel.Spatial)}
          onMouseUp={releasePTT(VoiceChannel.Spatial)}
          onMouseLeave={releasePTT(VoiceChannel.Spatial)}
          onTouchStart={holdPTT(VoiceChannel.Spatial)}
          onTouchEnd={releasePTT(VoiceChannel.Spatial)}
        >
          按住空间语音（{formatKey(status.settings.pttSpatialKey)}）
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-ptt-squad"
          disabled={status.lifecycle !== 'ready'}
          onMouseDown={holdPTT(VoiceChannel.Squad)}
          onMouseUp={releasePTT(VoiceChannel.Squad)}
          onMouseLeave={releasePTT(VoiceChannel.Squad)}
          onTouchStart={holdPTT(VoiceChannel.Squad)}
          onTouchEnd={releasePTT(VoiceChannel.Squad)}
        >
          按住小队语音（{formatKey(status.settings.pttSquadKey)}）
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-set-spatial-key"
          onClick={() => setCapturingKey('spatial')}
        >
          {capturingKey === 'spatial' ? '按下新键…' : `改空间键（${formatKey(status.settings.pttSpatialKey)}）`}
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="voice-set-squad-key"
          onClick={() => setCapturingKey('squad')}
        >
          {capturingKey === 'squad' ? '按下新键…' : `改小队键（${formatKey(status.settings.pttSquadKey)}）`}
        </button>
      </div>
      <p className="muted" data-testid="voice-noise-mode">
        降噪模式：{noiseLabel(status)} · 采集：
        {status.captureMode === 'audioworklet'
          ? 'AudioWorklet'
          : status.captureMode === 'scriptprocessor'
            ? 'ScriptProcessor 回退'
            : '未启动'}{' '}
        · 传输：{status.transportKind === 'ws-fallback' ? 'WS 回退' : 'WT datagram'}
      </p>
      <p className="muted" data-testid="voice-mic-settings">
        麦克风实际设置：
        {micSettings
          ? `回声消除 ${String(micSettings.echoCancellation)} · 原生降噪 ${String(micSettings.noiseSuppression)} · AGC ${String(micSettings.autoGainControl)} · ${micSettings.sampleRate ?? '?'}Hz · ${micSettings.channelCount ?? '?'}ch`
          : '—'}
      </p>
      <p className="muted" data-testid="voice-stats">
        发送 {status.framesSent} · 接收 {status.framesReceived} · 解码 {status.framesDecoded} · 播放{' '}
        {status.framesPlayed} · 说话者 {status.speakers.length}
      </p>
      <div className="voice-settings" data-testid="voice-settings">
        <h3>语音设置</h3>
        <div className="voice-controls">
          <label>
            <input
              type="checkbox"
              data-testid="voice-enabled-toggle"
              checked={
                status.lifecycle === 'ready' ||
                status.lifecycle === 'listening-only' ||
                (status.settings.enabled && status.lifecycle === 'disabled')
              }
              disabled={unsupported || busy}
              onChange={(e) => void client.setEnabled(e.target.checked)}
            />
            语音总开关
          </label>
          <label>
            输入设备
            <select
              data-testid="voice-input-device"
              value={status.settings.inputDeviceId}
              disabled={unsupported}
              onChange={(e) => void client.setInputDevice(e.target.value)}
            >
              <option value="">默认设备</option>
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn secondary"
            data-testid="voice-refresh-devices"
            onClick={() => {
              void listAudioInputs().then(setDevices);
            }}
          >
            刷新设备
          </button>
        </div>
        <div className="voice-controls">
          <label>
            输入增益 {status.settings.inputGain.toFixed(1)}
            <input
              type="range"
              data-testid="voice-input-gain"
              min={0}
              max={3}
              step={0.1}
              value={status.settings.inputGain}
              onChange={(e) => client.setInputGain(Number(e.target.value))}
            />
          </label>
          <label>
            <input
              type="checkbox"
              data-testid="voice-agc"
              checked={status.settings.agc}
              onChange={(e) => void client.setAgc(e.target.checked)}
            />
            自动增益（AGC）
          </label>
        </div>
        <div className="voice-controls">
          <label>
            主音量 {status.settings.masterVolume.toFixed(1)}
            <input
              type="range"
              data-testid="voice-master-volume"
              min={0}
              max={2}
              step={0.1}
              value={status.settings.masterVolume}
              onChange={(e) => client.setVolumes({ masterVolume: Number(e.target.value) })}
            />
          </label>
          <label>
            空间语音音量 {status.settings.spatialVolume.toFixed(1)}
            <input
              type="range"
              data-testid="voice-spatial-volume"
              min={0}
              max={2}
              step={0.1}
              value={status.settings.spatialVolume}
              onChange={(e) => client.setVolumes({ spatialVolume: Number(e.target.value) })}
            />
          </label>
          <label>
            小队语音音量 {status.settings.squadVolume.toFixed(1)}
            <input
              type="range"
              data-testid="voice-squad-volume"
              min={0}
              max={2}
              step={0.1}
              value={status.settings.squadVolume}
              onChange={(e) => client.setVolumes({ squadVolume: Number(e.target.value) })}
            />
          </label>
        </div>
      </div>
      <div className="voice-players" data-testid="voice-players">
        <h3>说话与静音</h3>
        {status.activeSpeakers.length > 0 && (
          <ul data-testid="voice-speaking-list">
            {status.activeSpeakers.map((sp) => (
              <li
                key={`${sp.speakerId}:${sp.channel}`}
                data-testid={`voice-speaking-${sp.speakerId}`}
                data-channel={sp.channel}
              >
                🔊 玩家#{sp.speakerId}（{sp.channel === VoiceChannel.Squad ? '小队' : '空间'}）
              </li>
            ))}
          </ul>
        )}
        <ul data-testid="voice-player-list">
          {Array.from(
            new Set([
              ...status.knownSpeakerIds,
              ...status.settings.mutedPlayers
                .map((id) => Number(id))
                .filter((id) => Number.isFinite(id)),
            ]),
          )
            .sort((a, b) => a - b)
            .map((playerId) => {
              const muted = status.settings.mutedPlayers.includes(String(playerId));
              return (
                <li key={playerId} data-testid={`voice-player-${playerId}`} data-muted={muted ? 'true' : 'false'}>
                  玩家#{playerId}
                  <button
                    type="button"
                    className="btn secondary"
                    data-testid={`voice-mute-${playerId}`}
                    onClick={() => client.setMutedPlayer(playerId, !muted)}
                  >
                    {muted ? '取消静音' : '静音'}
                  </button>
                </li>
              );
            })}
        </ul>
        {status.knownSpeakerIds.length === 0 && status.settings.mutedPlayers.length === 0 && (
          <p className="hint" data-testid="voice-no-players">
            尚未收到其他玩家语音
          </p>
        )}
      </div>
      <p className="hint">建议佩戴耳机避免回声；按住 {formatKey(status.settings.pttSpatialKey)}{' '}
        空间语音或 {formatKey(status.settings.pttSquadKey)} 小队语音说话。</p>
    </div>
  );
}
