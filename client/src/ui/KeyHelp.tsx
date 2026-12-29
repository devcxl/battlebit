import { useSyncExternalStore } from 'react';
import {
  formatBindingKey,
  getGameSettings,
  getGameSettingsStore,
  subscribeGameSettings,
  type GameBindingMap,
  type GameSettings,
} from '../input/settings';

export interface KeyBindingGroup {
  title: string;
  items: Array<{ keys: string[]; action: string }>;
}

function buildGroups(bindings: GameBindingMap): KeyBindingGroup[] {
  const key = (id: keyof GameBindingMap) => formatBindingKey(bindings[id]);
  return [
    {
      title: '移动与视角',
      items: [
        {
          keys: [key('moveForward'), key('moveLeft'), key('moveBack'), key('moveRight')],
          action: '移动',
        },
        { keys: ['鼠标'], action: '转动视角' },
        { keys: ['Esc'], action: '释放鼠标 / 打开游戏菜单' },
        { keys: [key('jump')], action: '跳跃' },
        { keys: [key('sprint')], action: '冲刺' },
        { keys: [key('crouch')], action: '下蹲' },
      ],
    },
    {
      title: '战斗',
      items: [
        { keys: [key('fire')], action: '开火' },
        { keys: [key('aim')], action: '瞄准（开镜）' },
        { keys: [key('reload')], action: '换弹' },
        { keys: [key('switchWeapon')], action: '切换武器' },
        { keys: [key('weaponSlot1'), key('weaponSlot2')], action: '主武器 / 副武器' },
      ],
    },
    {
      title: '战地与支援',
      items: [
        { keys: [key('bandage')], action: '绷带自疗' },
        { keys: [key('dragOrRepair')], action: '拖拽 / 修复' },
        { keys: [key('giveUp')], action: '放弃治疗' },
        { keys: [key('gadget')], action: '使用兵种装备' },
        { keys: [key('medicKitPlace')], action: '放置治疗包' },
        { keys: [key('detonate')], action: '引爆 C4' },
        { keys: [key('vehicleHorn')], action: '载具喇叭（乘车）' },
        { keys: [key('beacon')], action: '放置小队信标' },
        { keys: ['Z'], action: '标记前方（可在标记面板改键）' },
        { keys: [key('interact')], action: '上车 / 下车' },
      ],
    },
    {
      title: '语音',
      items: [
        { keys: [key('voiceSpatial')], action: '按住空间语音' },
        { keys: [key('voiceSquad')], action: '按住小队语音' },
      ],
    },
  ];
}

/** 默认按键一览（向后兼容旧导出；组件内按当前绑定实时渲染）。 */
export const KEY_BINDING_GROUPS: KeyBindingGroup[] = buildGroups(
  getGameSettingsStore().get().bindings,
);

/** 玩家可读的按键帮助：统一 keycap 样式，可在 HUD 与设置弹窗复用。 */
export function KeyHelp() {
  const settings: GameSettings = useSyncExternalStore(
    subscribeGameSettings,
    getGameSettings,
    getGameSettings,
  );
  const groups = buildGroups(settings.bindings);
  return (
    <div className="key-help" data-testid="key-help">
      {groups.map((group) => (
        <section className="key-help-group" key={group.title} aria-label={group.title}>
          <h4>{group.title}</h4>
          <ul>
            {group.items.map((item) => (
              <li key={item.action}>
                <span className="key-help-keys">
                  {item.keys.map((key, index) => (
                    <kbd className="keycap" key={`${key}-${index}`}>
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
