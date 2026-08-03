import { describe, expect, it } from 'vitest';
import { createBotVisual, disposeEntityVisual } from './entity-visual';

describe('实体可视对象资源管理', () => {
  it('销毁 Bot 可视对象时移除全部网格子节点', () => {
    const visual = createBotVisual('red');
    expect(visual.children.length).toBeGreaterThan(0);

    disposeEntityVisual(visual);

    expect(visual.children).toHaveLength(0);
  });
});
