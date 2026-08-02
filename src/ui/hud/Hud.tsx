import { useSyncExternalStore } from 'react';
import { useGame, type HudSnapshot } from '../GameEngineProvider';

const empty: HudSnapshot = {
  hp: 100, armor: 100, magAmmo: 30, reserveAmmo: 120,
  weaponName: '步枪', ads: false, kills: 0,
  matchState: 'menu', winner: null,
};

export function Hud() {
  const game = useGame();
  const hud = useSyncExternalStore<HudSnapshot>(
    game?.subscribe ?? (() => () => {}),
    () => game?.getHudSnapshot() ?? empty,
  );

  if (hud.matchState === 'menu') return null;

  return (
    <div style={{
      position: 'fixed', inset: 0, pointerEvents: 'none', fontFamily: 'monospace', color: '#fff',
    }}>
      {/* 左下：血量/护甲 */}
      <div style={{ position: 'absolute', bottom: 20, left: 20 }}>
        <div>HP: {Math.round(hud.hp)} <Bar width={100} value={hud.hp} max={100} color="#4f4" /></div>
        <div>AP: {Math.round(hud.armor)} <Bar width={100} value={hud.armor} max={100} color="#48f" /></div>
      </div>

      {/* 右下：弹药 */}
      <div style={{ position: 'absolute', bottom: 20, right: 20, textAlign: 'right' }}>
        <div>{hud.weaponName}</div>
        <div style={{ fontSize: '1.5em' }}>
          {hud.magAmmo} / {hud.reserveAmmo}
        </div>
      </div>

      {/* 中央：准星 */}
      <div style={{
        position: 'absolute', top: '50%', left: '50%',
        transform: 'translate(-50%, -50%)',
        fontSize: hud.ads ? '0.8em' : '1.2em',
      }}>
        +
      </div>

      {/* 顶部：击杀数 */}
      <div style={{ position: 'absolute', top: 10, right: 20 }}>
        击杀: {hud.kills}
      </div>
    </div>
  );
}

function Bar({ width, value, max, color }: { width: number; value: number; max: number; color: string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <span style={{
      display: 'inline-block', width, height: 10, background: '#333', marginLeft: 8, verticalAlign: 'middle',
    }}>
      <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: color, transition: 'width 0.1s' }} />
    </span>
  );
}
