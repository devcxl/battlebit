import './app.css';

/** 占位画面：T1 仅验证工程装配与挂载，渲染层由 T3 替换为 Three.js。 */
export function App(): JSX.Element {
  return (
    <main className="app-placeholder">
      <h1>BattleBit 单人复刻</h1>
      <p>项目骨架已就绪（T1）— 渲染器将在 T3 接入</p>
      <canvas id="game-canvas" aria-label="游戏画面占位" />
    </main>
  );
}
