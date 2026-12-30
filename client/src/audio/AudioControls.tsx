import { useEffect, useState, type MouseEvent } from 'react';
import { createDefaultAudioEngine, type AudioDebugApi } from './engine';
import { SoundEventRouter, type LocalSoundAction } from './event-mapping';
import {
  AUDIO_BUSES,
  AudioSettingsStore,
  gainToDb,
  sliderToGain,
  type AudioBus,
} from './settings';
import type { AudioDebugState } from './types';
import { getGameSettings, subscribeGameSettings } from '../input/settings';
import { setVoiceOutputBusGain } from '../voice/gateway-bridge';
import { installUiClickSound } from './ui-click';

const BUS_LABELS: Record<AudioBus, { label: string; testId: string; hint: string }> = {
  master: { label: '主音量', testId: 'audio-master-volume', hint: '全局总音量' },
  sfx: { label: '音效', testId: 'audio-bus-sfx', hint: '武器/移动/战斗/载具/破坏' },
  ui: { label: '界面', testId: 'audio-bus-ui', hint: 'UI 与播报（不被语音压低）' },
  voice: { label: '语音', testId: 'audio-bus-voice', hint: '队友语音输出（触发时自动压低音效）' },
  ambience: { label: '环境', testId: 'audio-bus-ambience', hint: '风声环境循环' },
};

function dbLabel(volume: number): string {
  const db = gainToDb(sliderToGain(volume));
  return db === null ? '静音' : `${db.toFixed(1)} dB`;
}

export function AudioControls() {
  const [engine] = useState(() => createDefaultAudioEngine({ settingsStore: new AudioSettingsStore() }));
  const [router] = useState(
    () =>
      new SoundEventRouter({
        sink: { play: (slotId, options) => engine.play(slotId, options) },
      }),
  );
  const [state, setState] = useState<AudioDebugState>(() => engine.getDebugState());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const api: AudioDebugApi = {
      engine,
      getDebugState: () => engine.getDebugState(),
      play: (slotId, options) => engine.play(slotId, options),
      unlock: () => engine.unlock(),
      setMasterVolume: (volume) => engine.setMasterVolume(volume),
      setMuted: (muted) => engine.setMuted(muted),
      setBusVolume: (bus, volume) => engine.setBusVolume(bus, volume),
      setVoiceActivity: (active) => engine.setVoiceActivity(active),
      setFeedbackIntensity: (patch) => engine.setFeedbackIntensity(patch),
      setListener: (position, yaw) => engine.setListener(position, yaw),
      sampleMasterPeak: () => engine.sampleMasterPeak(),
      setLoop: (id, slotId, options) => engine.setLoop(id, slotId, options),
      stopLoop: (id) => engine.stopLoop(id),
      playEvent: (key, options) => router.trigger(key, options),
      handleLocalAction: (action, options) => router.handleLocalAction(action as LocalSoundAction, options),
      getEventDebugState: () => router.getDebugState(),
      setCategoryVolume: (category, volume) => engine.setCategoryVolume(category, volume),
    };
    (window as unknown as { __battlebitAudio?: AudioDebugApi }).__battlebitAudio = api;
    const unsubscribe = engine.subscribe(setState);
    const applyFeedback = () => {
      const settings = getGameSettings();
      engine.setFeedbackIntensity({
        reducedMotion: settings.reducedMotion,
        shakeIntensity: settings.shakeIntensity,
        hitStopScale: settings.hitStopScale,
      });
    };
    applyFeedback();
    const unsubscribeGame = subscribeGameSettings(applyFeedback);
    const onVisibility = () => {
      void engine.setPageHidden(document.hidden);
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
      if (document.hidden) onVisibility();
    }
    setVoiceOutputBusGain(engine.getVoiceOutputGain());
    const uninstallUiClick = installUiClickSound({
      onUiClick: () => {
        // Keep pre-unlock lazy loading untouched; click tones only after unlock.
        if (engine.getDebugState().unlocked) router.trigger('ui_click');
      },
    });
    // Audio assets (54 WAVs) are intentionally NOT fetched on page load.
    // `engine.unlock()` starts loading key slots from the first user gesture;
    // remaining slots follow asynchronously. Individual plays also lazy-load
    // their slot and fall back to procedural synthesis if fetching fails.
    return () => {
      uninstallUiClick();
      unsubscribe();
      unsubscribeGame();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      const target = window as unknown as { __battlebitAudio?: AudioDebugApi };
      if (target.__battlebitAudio === api) delete target.__battlebitAudio;
    };
  }, [engine, router]);

  // Keep the voice playback output bus aligned with the engine Voice bus.
  useEffect(() => {
    setVoiceOutputBusGain(engine.getVoiceOutputGain());
  }, [engine, state.busVolumes.voice, state.muted]);

  const handleUnlock = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const ok = await engine.unlock();
      if (ok) engine.play('ui_confirm');
    } finally {
      setBusy(false);
      setState(engine.getDebugState());
    }
  };

  const handleBus = (bus: AudioBus, value: number) => {
    engine.setBusVolume(bus, value);
  };

  return (
    <div className="audio-panel" data-testid="audio-panel">
      <h2>音效引擎</h2>
      <p className="muted" data-testid="audio-status">
        音效上下文：{state.contextState} · 关键音 {state.readyKeySlots}/{state.totalKeySlots} · 活跃声音{' '}
        {state.activeVoices}/{state.maxVoices} · 程序化兜底 {state.totalFallbacks}
        {state.paused ? ' · 标签页后台已暂停' : ''}
        {state.voiceDucking ? ' · 语音压低音效中' : ''}
      </p>
      {state.degraded && (
        <p className="error" role="alert" data-testid="audio-degraded">
          {state.degraded}。游戏可继续游玩；请检查系统音频输出设备或浏览器音频权限后重试。
        </p>
      )}
      <div className="audio-settings">
        {AUDIO_BUSES.map((bus) => {
          const meta = BUS_LABELS[bus];
          const volume = state.busVolumes[bus];
          return (
            <label key={bus} title={meta.hint}>
              {meta.label}（{dbLabel(volume)}）
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                data-testid={meta.testId}
                aria-label={`${meta.label}音量`}
                onChange={(e) => handleBus(bus, Number(e.target.value))}
              />
              <span data-testid={`${meta.testId}-value`}>
                {bus === 'master' ? `${Math.round(volume * 100)}% · ${dbLabel(volume)}` : `${Math.round(volume * 100)}%`}
              </span>
            </label>
          );
        })}
        <p className="hint" data-testid="audio-bus-hint">
          音量滑条按 gain² 换算为 dB，0% 为完全静音；设置会自动保存在当前浏览器。语音说话时会自动压低音效/环境（独立 duck，不覆盖你的滑条），关键战斗反馈走未压低通路。
        </p>
        <label>
          <input
            type="checkbox"
            checked={state.muted}
            data-testid="audio-mute"
            onChange={(e) => engine.setMuted(e.target.checked)}
          />
          静音全部音效
        </label>
      </div>
      <button
        type="button"
        className="btn secondary"
        data-testid="audio-unlock"
        data-ui-sound="off"
        onClick={handleUnlock}
        disabled={busy}
      >
        {busy ? '启用中…' : '启用音效并播放关键音'}
      </button>
    </div>
  );
}
