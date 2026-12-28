export interface KeyBindingGroup {
  title: string;
  items: Array<{ keys: string[]; action: string }>;
}

export const KEY_BINDING_GROUPS: KeyBindingGroup[] = [
  {
    title: '移动与视角',
    items: [
      { keys: ['W', 'A', 'S', 'D'], action: '移动' },
      { keys: ['鼠标'], action: '转动视角' },
      { keys: ['Esc'], action: '释放鼠标 / 打开游戏菜单' },
      { keys: ['Space'], action: '跳跃' },
    ],
  },
  {
    title: '战斗',
    items: [
      { keys: ['左键'], action: '开火' },
      { keys: ['右键'], action: '瞄准（开镜）' },
      { keys: ['R'], action: '换弹' },
      { keys: ['Q'], action: '切换武器' },
      { keys: ['1', '2'], action: '主武器 / 副武器' },
    ],
  },
  {
    title: '战地与支援',
    items: [
      { keys: ['H'], action: '绷带自疗' },
      { keys: ['F'], action: '拖拽 / 修复' },
      { keys: ['X'], action: '放弃治疗' },
      { keys: ['G'], action: '使用兵种装备' },
      { keys: ['C'], action: '引爆 C4' },
      { keys: ['N'], action: '放置小队信标' },
      { keys: ['Z'], action: '标记前方（可在标记面板改键）' },
      { keys: ['E'], action: '上车 / 下车' },
    ],
  },
];

/** 玩家可读的按键帮助：统一 keycap 样式，可在 HUD 与设置弹窗复用。 */
export function KeyHelp() {
  return (
    <div className="key-help" data-testid="key-help">
      {KEY_BINDING_GROUPS.map((group) => (
        <section className="key-help-group" key={group.title} aria-label={group.title}>
          <h4>{group.title}</h4>
          <ul>
            {group.items.map((item) => (
              <li key={item.action}>
                <span className="key-help-keys">
                  {item.keys.map((key) => (
                    <kbd className="keycap" key={key}>
                      {key}
                    </kbd>
                  ))}
                </span>
                <span>{item.action}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
