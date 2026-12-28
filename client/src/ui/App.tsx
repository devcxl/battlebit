import { useEffect, useRef, useState } from 'react';
import { mountPlaceholderScene, type SceneHandle } from '../render/placeholder-scene';

type HealthState = 'checking' | 'ok' | 'unavailable';

export function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const [health, setHealth] = useState<HealthState>('checking');
  const [sceneReady, setSceneReady] = useState(false);

  useEffect(() => {
    let handle: SceneHandle | undefined;
    try {
      if (mountRef.current) {
        handle = mountPlaceholderScene(mountRef.current);
        setSceneReady(true);
      }
    } catch {
      setSceneReady(false);
    }
    return () => handle?.dispose();
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('unhealthy'))))
      .then(() => {
        if (!cancelled) setHealth('ok');
      })
      .catch(() => {
        if (!cancelled) setHealth('unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="shell">
      <div className="scene" ref={mountRef} data-testid="scene-mount" />
      <section className="panel">
        <h1>BattleBit Remastered 多人版</h1>
        <p>客户端占位页：渲染与联机功能将在后续里程碑接入。</p>
        <dl>
          <dt>API 健康</dt>
          <dd data-testid="api-health">
            {health === 'checking' ? '检查中…' : health === 'ok' ? '正常' : '不可用'}
          </dd>
          <dt>占位场景</dt>
          <dd data-testid="scene-state">{sceneReady ? '已加载' : '降级（无 WebGL）'}</dd>
        </dl>
      </section>
    </main>
  );
}
