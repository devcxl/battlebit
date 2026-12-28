import { useEffect, useState, type MouseEvent } from 'react';
import { createDefaultAudioEngine, type AudioDebugApi } from './engine';
import { SoundEventRouter, type LocalSoundAction } from './event-mapping';
import type { AudioDebugState } from './types';

export function AudioControls() {
  const [engine] = useState(() => createDefaultAudioEngine());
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
      playEvent: (key, options) => router.trigger(key, options),
      handleLocalAction: (action, options) => router.handleLocalAction(action as LocalSoundAction, options),
      getEventDebugState: () => router.getDebugState(),
      setCategoryVolume: (category, volume) => engine.setCategoryVolume(category, volume),
    };
    (window as unknown as { __battlebitAudio?: AudioDebugApi }).__battlebitAudio = api;
    const unsubscribe = engine.subscribe(setState);
    // Audio assets (50 WAVs) are intentionally NOT fetched on page load.
    // `engine.unlock()` starts loading key slots from the first user gesture;
    // remaining slots follow asynchronously. Individual plays also lazy-load
    // their slot and fall back to procedural synthesis if fetching fails.
    return () => {
      unsubscribe();
      const target = window as unknown as { __battlebitAudio?: AudioDebugApi };
      if (target.__battlebitAudio === api) delete target.__battlebitAudio;
    };
  }, [engine, router]);

  const handleUnlock = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      await engine.unlock();
      engine.play('ui_confirm');
    } finally {
      setBusy(false);
      setState(engine.getDebugState());
    }
  };

  return (
    <div className="audio-panel" data-testid="audio-panel">
      <h2>音效引擎</h2>
      <p className="muted" data-testid="audio-status">
        音效上下文：{state.contextState} · 关键音 {state.readyKeySlots}/{state.totalKeySlots} · 活跃声音{' '}
        {state.activeVoices}/{state.maxVoices} · 程序化兜底 {state.totalFallbacks}
      </p>
      <div className="audio-settings">
        <label>
          主音量
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={state.masterVolume}
            data-testid="audio-master-volume"
            onChange={(e) => engine.setMasterVolume(Number(e.target.value))}
          />
          <span data-testid="audio-master-volume-value">{Math.round(state.masterVolume * 100)}%</span>
        </label>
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
        onClick={handleUnlock}
        disabled={busy}
      >
        {busy ? '启用中…' : '启用音效并播放关键音'}
      </button>
    </div>
  );
}
