import { useState, useCallback } from 'react';
import { Hud } from './hud/Hud';
import { MainMenu, EndScreen } from './menus/Menus';
import { useGame, GameEngineProvider, type GameAPI, type HudSnapshot } from './GameEngineProvider';
import './app.css';

function GameView() {
  const game = useGame();
  const hud = game?.getHudSnapshot() ?? { matchState: 'menu' as const, winner: null, hp: 100, armor: 100, magAmmo: 30, reserveAmmo: 120, weaponName: '步枪', ads: false, kills: 0 };

  if (hud.matchState === 'menu') {
    return <MainMenu onStart={() => game?.startMatch()} />;
  }

  if (hud.matchState === 'finished') {
    return <EndScreen hud={hud} onRestart={() => game?.startMatch()} />;
  }

  return <Hud />;
}

interface Props {
  api: GameAPI;
  onMount?: () => void;
  onUnmount?: () => void;
}

export function App({ api, onMount, onUnmount }: Props) {
  return (
    <GameEngineProvider api={api} onMount={onMount} onUnmount={onUnmount}>
      <GameView />
    </GameEngineProvider>
  );
}
