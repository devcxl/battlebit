import { describe, expect, it } from 'vitest';
import { AnimationClip, Group } from 'three';
import { createBotVisual, disposeEntityVisual } from './entity-visual';

describe('实体可视对象资源管理', () => {
  it('销毁 Bot 可视对象时移除全部网格子节点', () => {
    const visual = createBotVisual('red');
    expect(visual.children.length).toBeGreaterThan(0);

    disposeEntityVisual(visual);

    expect(visual.children).toHaveLength(0);
  });

  it('角色模型可用时使用 GLB 克隆而非胶囊回退', () => {
    const source = new Group();
    source.name = 'cc0-character-source';

    const visual = createBotVisual('red', source);

    expect(visual.getObjectByName('asset-character')).toBeDefined();
  });

  it('带动画的角色模型初始化 idle 动画控制器', () => {
    const source = new Group();
    const visual = createBotVisual('red', {
      scene: source,
      animations: [new AnimationClip('CharacterArmature|Idle_Gun', 1)],
    });

    expect(visual.userData.mixer).toBeDefined();
  });
});
