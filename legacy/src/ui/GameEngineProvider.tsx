/**
 * GameEngineProvider — React 生命周期桥（技术方案 §2.1.4）。
 * mount 时创建引擎实例并启动 rAF，unmount 时销毁。
 */

import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import type { InputSettings } from './input-bridge';

export interface GameAPI {
  startMatch: () => void;
  pauseMatch: () => void;
  resumeMatch: () => void;
  getInputSettings: () => InputSettings;
  setInputSettings: (settings: InputSettings) => void;
  getHudSnapshot: () => HudSnapshot;
  subscribe: (fn: () => void) => () => void;
}

export interface PointHud {
  id: string;
  owner: 'blue' | 'red' | null;
  progress: number;
}

export interface HudSnapshot {
  hp: number;
  armor: number;
  stamina: number;
  sprinting: boolean;
  hitMarkerVisible: boolean;
  killMessage: string | null;
  magAmmo: number;
  reserveAmmo: number;
  weaponName: string;
  ads: boolean;
  pointerLocked: boolean;
  kills: number;
  deaths: number;
  matchState: string;
  winner: string | null;
  points: PointHud[];
}

const GameContext = createContext<GameAPI | null>(null);

export function useGame(): GameAPI | null {
  return useContext(GameContext);
}

interface Props {
  children: ReactNode;
  api: GameAPI;
  onMount?: () => void;
  onUnmount?: () => void;
}

export function GameEngineProvider({ children, api, onMount, onUnmount }: Props) {
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { onMount?.(); mounted.current = true; }
    return () => onUnmount?.();
  }, []);
  return <GameContext.Provider value={api}>{children}</GameContext.Provider>;
}
