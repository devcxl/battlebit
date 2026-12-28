import { useEffect, useState, type MouseEvent } from 'react';
import { createDefaultAudioEngine, type AudioDebugApi } from './engine';
import type { AudioDebugState } from './types';

export function AudioControls() {
  const [engine] = useState(() => createDefaultAudioEngine());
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
    };
    (window as unknown as { __battlebitAudio?: AudioDebugApi }).__battlebitAudio = api;
    const unsubscribe = engine.subscribe(setState);
    void engine.start();
    return () => {
      unsubscribe();
      const target = window as unknown as { __battlebitAudio?: AudioDebugApi };
      if (target.__battlebitAudio === api) delete target.__battlebitAudio;
    };
  }, [engine]);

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
