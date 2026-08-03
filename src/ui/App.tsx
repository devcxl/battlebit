import { useState, useEffect } from 'react';
import { Hud } from './hud/Hud';
import { MainMenu, EndScreen, PauseMenu } from './menus/Menus';
import { useGame, GameEngineProvider, type GameAPI, type HudSnapshot } from './GameEngineProvider';
import './app.css';

const defaultHud: HudSnapshot = {
  matchState: 'menu', winner: null, hp: 100, armor: 100,
  stamina: 100, sprinting: false,
  hitMarkerVisible: false, killMessage: null,
  magAmmo: 30, reserveAmmo: 120, weaponName: '步枪',
  ads: false, pointerLocked: false, kills: 0, deaths: 0, points: [],
};

function GameView() {
  const game = useGame();
  const [hud, setHud] = useState<HudSnapshot>(() => game?.getHudSnapshot() ?? defaultHud);

  useEffect(() => {
    if (!game) return;
    return game.subscribe(() => {
      setHud(game.getHudSnapshot());
    });
  }, [game]);

  if (hud.matchState === 'menu') {
    return <MainMenu onStart={() => game?.startMatch()} />;
  }

  if (hud.matchState === 'finished') {
    return <EndScreen hud={hud} onRestart={() => game?.startMatch()} />;
  }

  if (hud.matchState === 'paused') {
    return game && <PauseMenu
      settings={game.getInputSettings()}
      onResume={() => game.resumeMatch()}
      onSettingsChange={(settings) => game.setInputSettings(settings)}
    />;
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
