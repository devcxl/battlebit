import { useState, useEffect } from 'react';
import { useGame, type HudSnapshot } from '../GameEngineProvider';

const empty: HudSnapshot = {
  hp: 100, armor: 100, stamina: 100, sprinting: false, hitMarkerVisible: false, killMessage: null,
  magAmmo: 30, reserveAmmo: 120, weaponName: '步枪', ads: false, pointerLocked: false, kills: 0, deaths: 0,
  matchState: 'menu', winner: null, points: [],
};

export function Hud() {
  const game = useGame();
  const [hud, setHud] = useState<HudSnapshot>(() => game?.getHudSnapshot() ?? empty);

  useEffect(() => {
    if (!game) return;
    return game.subscribe(() => {
      setHud(game.getHudSnapshot());
    });
  }, [game]);

  if (hud.matchState === 'menu') return null;

  return (
    <div style={{
      position: 'fixed', inset: 0, pointerEvents: 'none', fontFamily: 'monospace', color: '#fff',
    }}>
      {/* 左下：血量/护甲/耐力 */}
      <div style={{ position: 'absolute', bottom: 20, left: 20 }}>
        <div>HP: {Math.round(hud.hp)} <Bar width={100} value={hud.hp} max={100} color="#4f4" /></div>
        <div>AP: {Math.round(hud.armor)} <Bar width={100} value={hud.armor} max={100} color="#48f" /></div>
        <div>ST: {Math.round(hud.stamina)} <Bar width={100} value={hud.stamina} max={100} color={hud.sprinting ? '#fa0' : '#aa4'} /></div>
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

      {hud.hitMarkerVisible && (
        <div style={{
          position: 'absolute', top: '50%', left: '50%',
          transform: 'translate(-50%, -50%) rotate(45deg)',
          fontSize: '2.5em', fontWeight: 'bold', color: '#fff',
          textShadow: '0 0 5px #000',
        }}>
          ×
        </div>
      )}

      {hud.killMessage && (
        <div style={{
          position: 'absolute', top: '18%', left: '50%', transform: 'translateX(-50%)',
          color: '#ffdb62', fontWeight: 'bold', textShadow: '0 2px 3px #000',
        }}>
          {hud.killMessage}
        </div>
      )}

      {!hud.pointerLocked && (
        <div style={{
          position: 'absolute', top: '58%', left: '50%', transform: 'translateX(-50%)',
          padding: '8px 14px', background: 'rgba(0,0,0,0.62)', border: '1px solid #aaa',
        }}>
          点击战场以锁定鼠标 · Esc 暂停
        </div>
      )}

      {/* 顶部：击杀数 */}
      <div style={{ position: 'absolute', top: 10, right: 20 }}>
        击杀: {hud.kills} | 死亡: {hud.deaths}
      </div>

      {/* 顶部中央：据点进度 */}
      <div style={{ position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)', display: 'flex', gap: 12 }}>
        {hud.points.map((p) => (
          <div key={p.id} style={{
            width: 90, textAlign: 'center', background: 'rgba(0,0,0,0.5)', padding: '4px 8px', borderRadius: 4,
          }}>
            <div style={{ fontSize: '0.75em', color: p.owner === 'blue' ? '#48f' : p.owner === 'red' ? '#f44' : '#aaa' }}>
              {p.id} {p.owner ? (p.owner === 'blue' ? '蓝' : '红') : '中立'}
            </div>
            <Bar width={74} value={p.progress} max={100} color={p.owner === 'blue' ? '#48f' : p.owner === 'red' ? '#f44' : '#aaa'} />
          </div>
        ))}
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
