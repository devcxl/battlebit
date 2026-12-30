import { useEffect, useState, type MutableRefObject, type RefObject } from 'react';
import type { GameSession } from '../net/game-client';
import { parseDebugQuery } from '../render/debug-overlay';
import {
  loadMapSourceOrderById,
  loadWorldPackageById,
} from '../render/map-registry';
import {
  WorldRenderer,
  createInitialWorldUiState,
  type WorldUiState,
} from '../render/world-renderer';
import { createEmptyModelCatalog, type ModelCatalog } from '../models/catalog';
import { loadDefaultModelCatalog } from '../models/default-catalog';
import type { CommandBus } from '../state/command-bus';
import type { WorldStore } from '../state/world-store';
import {
  createInitialWorldLoadState,
  type WorldLoadState,
} from '../ui/WorldLoadingOverlay';

function markPerformance(name: string): void {
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
      performance.mark(name);
    }
  } catch {
    // Performance marks are diagnostic only.
  }
}

export interface WorldRendererHookOptions {
  mountRef: RefObject<HTMLDivElement | null>;
  rendererRef: MutableRefObject<WorldRenderer | null>;
  store: WorldStore<WorldUiState>;
  bus: CommandBus;
  renderMapId: string;
  activeSessionRef: MutableRefObject<GameSession | null>;
  wantFirstPersonRef: MutableRefObject<boolean>;
}

export interface WorldRendererHookResult {
  worldLoad: WorldLoadState;
  /** 失败/模型警告时重试重新加载世界包与渲染器。 */
  retryWorld: () => void;
}

/**
 * 世界渲染器生命周期与资源加载：
 * - 按 renderMapId 加载紧凑地图包/模型目录并按一帧让出首屏绘制；
 * - 创建/销毁 WorldRenderer 并在重挂载后重新 attach 活动会话与第一人称状态；
 * - 以低频状态写入 WorldStore（WorldRenderer 仍控制 10Hz UI 发布）。
 */
export function useWorldRenderer({
  mountRef,
  rendererRef,
  store,
  bus,
  renderMapId,
  activeSessionRef,
  wantFirstPersonRef,
}: WorldRendererHookOptions): WorldRendererHookResult {
  const [worldLoad, setWorldLoad] = useState<WorldLoadState>(() => createInitialWorldLoadState());
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let renderer: WorldRenderer | undefined;
    const controller = new AbortController();
    const debugQuery = parseDebugQuery(window.location.search);
    let lastProgress = -1;
    const report = (progress: number, label: string) => {
      if (cancelled) return;
      const clamped = Math.min(Math.max(progress, 0), 1);
      const rounded = Math.round(clamped * 100);
      if (rounded === lastProgress) return;
      lastProgress = rounded;
      setWorldLoad((current) => ({
        ...current,
        phase: 'loading',
        progress: clamped,
        label,
        error: null,
      }));
    };

    store.update({
      ...createInitialWorldUiState(),
      status: 'loading',
      mapId: renderMapId,
    });
    store.flushNow();
    setWorldLoad({ ...createInitialWorldLoadState() });

    async function initWorld() {
      let modelWarning: string | null = null;
      try {
        const mapPromise = loadWorldPackageById(renderMapId, {
          signal: controller.signal,
          onProgress: (fraction, label) => report(0.05 + fraction * 0.55, label),
        });
        const sourcePromise = loadMapSourceOrderById(renderMapId).catch(() => null);
        const modelPromise = loadDefaultModelCatalog({
          signal: controller.signal,
          onProgress: (fraction) => report(0.6 + fraction * 0.28, '加载模型数据'),
        }).then(
          (catalog) => catalog,
          (err) => {
            if (controller.signal.aborted) return null;
            modelWarning = `模型数据加载失败，已使用占位模型：${
              err instanceof Error ? err.message : String(err)
            }`;
            console.warn(modelWarning);
            return null;
          },
        );
        const pkg = await mapPromise;
        const [sourceOrder, loadedCatalog] = await Promise.all([sourcePromise, modelPromise]);
        if (cancelled || !mountRef.current) return;
        // Yield one frame so the loading overlay paints and initial controls
        // stay responsive before the synchronous Three.js world build.
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          // 后台标签页或被测试替换的 rAF 可能不触发，保留定时器兜底避免加载卡住。
          const fallback = setTimeout(finish, 60);
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              clearTimeout(fallback);
              finish();
            });
          }
        });
        if (cancelled || !mountRef.current) return;
        report(0.9, '构建渲染场景');
        const modelCatalog: ModelCatalog =
          loadedCatalog ?? createEmptyModelCatalog([modelWarning ?? '模型数据加载失败']);
        renderer = new WorldRenderer(mountRef.current, pkg, {
          store,
          commandBus: bus,
          initialPreset: 'overview',
          debug: debugQuery.enabled,
          debugLayers: debugQuery.layers,
          sourceOrder,
          modelCatalog,
        });
        rendererRef.current = renderer;
        // Attach the live session / first-person camera immediately (same as
        // before preload) so rapid quick-join flows never observe a
        // third-person frame while assets finish preloading.
        if (activeSessionRef.current) {
          renderer.attachSession(activeSessionRef.current);
          if (wantFirstPersonRef.current) renderer.setFirstPerson(true);
        }
        // Preload map-specific scene assets (HDRI/PBR textures/props) and the
        // first-person GLB, then compile shaders, all while the loading
        // overlay is visible so entering the match does not hitch.
        report(0.92, '预加载场景资产');
        await renderer.preloadAssets((fraction, label) => {
          report(0.92 + Math.min(Math.max(fraction, 0), 1) * 0.07, label);
        });
        if (cancelled) return;
        if (activeSessionRef.current && wantFirstPersonRef.current) {
          renderer.setFirstPerson(true);
        }
        report(1, '世界就绪');
        setWorldLoad({
          phase: 'ready',
          progress: 1,
          label: '世界就绪',
          error: null,
          warning: modelWarning,
        });
        markPerformance('battlebit:world-ready');
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setWorldLoad({
          phase: 'error',
          progress: 0,
          label: '加载失败',
          error: message,
          warning: null,
        });
        store.update({
          status: 'error',
          error: message,
          stats: null,
          presetId: '',
          presets: [],
          mapId: renderMapId,
          debug: null,
          quality: null,
          benchmark: null,
          firstPerson: false,
          destruction: null,
          qualityNotice: null,
        });
        store.flushNow();
      }
    }
    void initWorld();
    return () => {
      cancelled = true;
      controller.abort();
      rendererRef.current = null;
      renderer?.dispose();
    };
  }, [store, bus, renderMapId, loadAttempt, mountRef, rendererRef, activeSessionRef, wantFirstPersonRef]);

  return {
    worldLoad,
    retryWorld: () => setLoadAttempt((attempt) => attempt + 1),
  };
}
