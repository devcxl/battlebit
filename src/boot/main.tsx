import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../ui/App';

/** 装配入口：挂载 React UI 占位画面。
 * 后续任务（T3）在此接入 ThreeRenderer 与 GameCore 循环。 */
export function bootstrap(): void {
  const root = document.getElementById('root');
  if (!root) {
    throw new Error('缺少 #root 挂载节点');
  }
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

bootstrap();
