import { type HudSnapshot } from '../GameEngineProvider';

interface Props {
  onStart: () => void;
}

export function MainMenu({ onStart }: Props) {
  return (
    <div style={{
      position: 'fixed', inset: 0, display: 'flex',
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      background: '#111', color: '#fff', fontFamily: 'monospace', zIndex: 100, pointerEvents: 'auto',
    }}>
      <h1 style={{ fontSize: '3em', marginBottom: 20 }}>BattleBit 单人复刻</h1>
      <p style={{ color: '#888', marginBottom: 40 }}>低多边形大战场 FPS · Conquest 征服模式</p>
      <button onClick={onStart}
        style={{
          padding: '16px 48px', fontSize: '1.5em', cursor: 'pointer',
          background: '#339', color: '#fff', border: '2px solid #66f',
        }}>
        开始游戏
      </button>
      <div style={{ marginTop: 40, color: '#666', fontSize: '0.9em' }}>
        <p>WASD 移动 | Shift 冲刺 | Space 跳跃 | 鼠标瞄准 | 左键开火</p>
        <p>R 换弹 | 右键 ADS | G 手雷 | 1/2/3 切枪</p>
      </div>
    </div>
  );
}

interface EndProps {
  hud: HudSnapshot;
  onRestart: () => void;
}

export function EndScreen({ hud, onRestart }: EndProps) {
  return (
    <div style={{
      position: 'fixed', inset: 0, display: 'flex',
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.8)', color: '#fff', fontFamily: 'monospace', zIndex: 100, pointerEvents: 'auto',
    }}>
      <h1 style={{ fontSize: '2.5em', color: hud.winner === 'blue' ? '#48f' : '#f44' }}>
        {hud.winner === 'blue' ? '蓝方胜利' : hud.winner === 'red' ? '红方胜利' : '对局结束'}
      </h1>
      <p style={{ fontSize: '1.2em', margin: '20px 0' }}>
        击杀: {hud.kills}
      </p>
      <button onClick={onRestart}
        style={{
          padding: '12px 36px', fontSize: '1.2em', cursor: 'pointer',
          background: '#339', color: '#fff', border: '2px solid #66f', marginTop: 20,
        }}>
        再来一局
      </button>
    </div>
  );
}
