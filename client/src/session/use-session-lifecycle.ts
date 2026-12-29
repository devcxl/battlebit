import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { defaultLoadoutForClass, loadSavedLoadout } from '../classes/loadout';
import { getAccessToken, refreshSession } from '../auth/api';
import type { CommandBus } from '../state/command-bus';
import type { WorldRenderer } from '../render/world-renderer';
import { GameSession, type GameSessionDebug } from '../net/game-client';
import { getMapDefinition } from '../render/map-registry';
import { useThrottledSessionDebug } from '../ui/use-throttled-debug';
import { setGatewayVoiceTransport, setLocalVoicePlayerId } from '../voice/gateway-bridge';
import { GatewayVoiceTransport } from '../voice/transport';
import {
  createSessionCommands,
  type JoinUiState,
  type SessionCommands,
} from './session-commands';

export interface SessionLifecycleOptions {
  bus: CommandBus;
  rendererRef: MutableRefObject<WorldRenderer | null>;
  /** 初次加载时 URL ?map 预选的地图 id（离开房间恢复大厅时使用）。 */
  initialMapId: string;
  setRenderMapId: Dispatch<SetStateAction<string>>;
}

export interface SessionLifecycle {
  /** 当前唯一活动 GameSession（大厅为 null）。 */
  session: GameSession | null;
  /** 统一 Session/Command 公共接口（UI 只通过它发指令/连接/离开/冻结输入）。 */
  commands: SessionCommands;
  /** 10Hz 节流的只读调试/HUD 快照。 */
  debug: GameSessionDebug | null;
  joined: boolean;
  joinedRoomId: string;
  joinState: JoinUiState;
  hudVisible: boolean;
  setHudVisible: Dispatch<SetStateAction<boolean>>;
  gameMenuOpen: boolean;
  setGameMenuOpen: Dispatch<SetStateAction<boolean>>;
  joinRoom: (roomId: string) => Promise<void>;
  leaveRoom: () => void;
  /** 供世界渲染器重挂载/销毁后重新绑定会话（不暴露给 UI 组件）。 */
  activeSessionRef: MutableRefObject<GameSession | null>;
  wantFirstPersonRef: MutableRefObject<boolean>;
}

/**
 * 唯一的会话生命周期持有者：
 * - 创建/连接/排队/断开 GameSession、语音桥接、第一人称场景态；
 * - 排队/远程关闭状态同步；
 * - 10Hz 调试快照采样；
 * - 对外暴露统一 SessionCommands，避免 UI 组件各自建连接或直接持有 GameSession。
 */
export function useSessionLifecycle({
  bus,
  rendererRef,
  initialMapId,
  setRenderMapId,
}: SessionLifecycleOptions): SessionLifecycle {
  const activeSessionRef = useRef<GameSession | null>(null);
  const voiceUnsubRef = useRef<(() => void) | null>(null);
  const joiningRef = useRef(false);
  const wantFirstPersonRef = useRef(false);

  const [session, setSession] = useState<GameSession | null>(null);
  const [joined, setJoined] = useState(false);
  const [joinedRoomId, setJoinedRoomId] = useState('');
  const [joinState, setJoinState] = useState<JoinUiState>({ phase: 'idle' });
  const [hudVisible, setHudVisible] = useState(true);
  const [gameMenuOpen, setGameMenuOpen] = useState(false);

  const debug = useThrottledSessionDebug(session, Boolean(session));

  const teardownVoice = useCallback(() => {
    voiceUnsubRef.current?.();
    voiceUnsubRef.current = null;
    setGatewayVoiceTransport(null);
    setLocalVoicePlayerId(0);
  }, []);

  const setupVoice = useCallback(
    (next: GameSession) => {
      teardownVoice();
      setGatewayVoiceTransport(new GatewayVoiceTransport(next.createVoiceGatewayLink()));
      voiceUnsubRef.current = next.onPlayerIdChange((id) => setLocalVoicePlayerId(id));
    },
    [teardownVoice],
  );

  const cleanupSession = useCallback(
    (restoreLobbyMap: boolean) => {
      joiningRef.current = false;
      teardownVoice();
      const current = activeSessionRef.current;
      activeSessionRef.current = null;
      setSession(null);
      if (current) current.disconnect();
      rendererRef.current?.attachSession(null);
      wantFirstPersonRef.current = false;
      setJoined(false);
      setJoinedRoomId('');
      setGameMenuOpen(false);
      setHudVisible(true);
      setJoinState({ phase: 'idle' });
      if (restoreLobbyMap) {
        rendererRef.current?.setFirstPerson(false);
        bus.execute('camera.setPreset', 'overview');
        setRenderMapId((currentMap) => (currentMap === initialMapId ? currentMap : initialMapId));
      }
    },
    [bus, teardownVoice, rendererRef, initialMapId, setRenderMapId],
  );

  const joinRoom = useCallback(
    async (roomId: string) => {
      if (joiningRef.current) return;
      joiningRef.current = true;
      if (activeSessionRef.current) {
        cleanupSession(false);
        joiningRef.current = true;
      }
      setJoinState({ phase: 'connecting', roomLabel: roomId || '快速加入' });
      try {
        let token = getAccessToken();
        if (!token) {
          const restored = await refreshSession();
          token = restored?.accessToken ?? null;
        }
        if (!token) throw new Error('请先登录');
        const loadout = loadSavedLoadout() ?? defaultLoadoutForClass('assault');
        const next = new GameSession({ token, loadout, roomId });
        activeSessionRef.current = next;
        setSession(next);
        rendererRef.current?.attachSession(next);
        setupVoice(next);
        await next.connect();
        if (activeSessionRef.current !== next) {
          next.disconnect();
          return;
        }
        joiningRef.current = false;
        wantFirstPersonRef.current = true;
        setJoined(true);
        setJoinedRoomId(next.getDebug().roomId || roomId || '');
        setJoinState({ phase: 'idle' });
        setGameMenuOpen(false);
        setHudVisible(true);
        const mapId = next.getRoomMapId();
        if (mapId && getMapDefinition(mapId)) {
          setRenderMapId((current) => (current === mapId ? current : mapId));
        }
        // 加入成功即进入第一人称并退出鸟瞰/轨道相机；地图切换重挂载后由 initWorld 再应用。
        rendererRef.current?.setFirstPerson(true);
        const id = next.getPlayerId();
        if (id > 0) setLocalVoicePlayerId(id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const failed = activeSessionRef.current;
        activeSessionRef.current = null;
        teardownVoice();
        setSession(null);
        rendererRef.current?.attachSession(null);
        failed?.disconnect();
        joiningRef.current = false;
        setJoinState({ phase: 'error', roomLabel: roomId || '快速加入', message });
      }
    },
    [cleanupSession, setupVoice, teardownVoice, rendererRef, setRenderMapId],
  );

  const handleLeaveRoom = useCallback(() => {
    cleanupSession(true);
  }, [cleanupSession]);

  const commands = useMemo(
    () =>
      createSessionCommands(session, {
        join: joinRoom,
        leave: handleLeaveRoom,
      }),
    [session, joinRoom, handleLeaveRoom],
  );

  // 排队/远程关闭状态同步。
  useEffect(() => {
    if (!debug) return;
    if (!joined && activeSessionRef.current && debug.queued) {
      setJoinState((prev) =>
        prev.phase === 'queued' && prev.queuePosition === debug.queuePosition
          ? prev
          : { phase: 'queued', roomLabel: prev.roomLabel, queuePosition: debug.queuePosition },
      );
    }
    if (
      joined &&
      activeSessionRef.current &&
      (debug.status === 'closed' || debug.status === 'error')
    ) {
      const message = debug.error ?? '与服务器的连接已断开';
      cleanupSession(true);
      setJoinState({ phase: 'error', message });
    }
  }, [debug, joined, cleanupSession]);

  // 离开房间/卸载时清理活动会话，确保单账号单会话连接不并发。
  useEffect(() => {
    return () => {
      teardownVoice();
      activeSessionRef.current?.disconnect();
      activeSessionRef.current = null;
    };
  }, [teardownVoice]);

  return {
    session,
    commands,
    debug,
    joined,
    joinedRoomId,
    joinState,
    hudVisible,
    setHudVisible,
    gameMenuOpen,
    setGameMenuOpen,
    joinRoom,
    leaveRoom: handleLeaveRoom,
    activeSessionRef,
    wantFirstPersonRef,
  };
}
