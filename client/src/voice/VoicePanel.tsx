import { useCallback, useEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import { VoiceChannel } from '../protocol';
import { VoiceClient, type VoiceClientDeps, type VoiceStatus } from './VoiceClient';
import { loadDefaultRnnoise } from './rnnoise';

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

  useEffect(() => {
    let active = true;
    const unsubscribe = client.subscribe((next) => {
      if (active) setStatus(next);
    });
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
      };
      (window as unknown as { __battlebitVoice?: VoiceDebugApi }).__battlebitVoice = api;
    }
    void client.probe();
    return () => {
      active = false;
      unsubscribe();
      if (exposeDebugApi) {
        const target = window as unknown as { __battlebitVoice?: VoiceDebugApi };
        delete target.__battlebitVoice;
      }
      void client.dispose();
    };
  }, [client, exposeDebugApi]);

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
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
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
      <p className="hint">建议佩戴耳机避免回声；按住 {formatKey(status.settings.pttSpatialKey)}{' '}
        空间语音或 {formatKey(status.settings.pttSquadKey)} 小队语音说话。</p>
    </div>
  );
}
