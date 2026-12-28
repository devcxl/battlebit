import type { GameSessionDebug } from '../net/game-client';
import {
  getRPGConfig,
  getRepairToolConfig,
  rpgVariantLabel,
  toolRejectReasonLabel,
} from '../combat/engineer';
import { vehicleTypeLabel } from '../net/vehicle-state';

export interface EngineerHudProps {
  debug: GameSessionDebug | null;
  onSelectVariant?: (variant: string) => void;
  onRepairVehicle?: (vehicleId: number) => void;
}

/**
 * Engineer HUD: RPG-7 variant/ammo/cooldown selection and repair tool status
 * with nearby damaged vehicle repair buttons. Data comes from authoritative
 * ToolState frames and combat events; all actions are server adjudicated.
 */
export function EngineerHud({ debug, onSelectVariant, onRepairVehicle }: EngineerHudProps) {
  const tool = debug?.tool ?? null;
  const hud = debug?.combat?.hud;
  const gadget = debug?.loadout?.gadget ?? '';
  const toolId = tool?.toolId || (gadget === 'rpg7' || gadget === 'repair_tool' ? gadget : '');
  if (!toolId && !tool) return null;

  const rpgConfig = getRPGConfig();
  const repairConfig = getRepairToolConfig();
  const notice = tool && !tool.accepted ? tool.reason : hud?.toolNotice ?? '';
  const activeVariant = tool?.variant || hud?.rpgVariant || rpgConfig.defaultVariant;

  const variantAmmo = (id: string): { ammo: number; reserve: number } => {
    const fromTool = tool?.variants.find((v) => v.id === id);
    if (fromTool) return { ammo: fromTool.ammo, reserve: fromTool.reserve };
    const cfg = rpgConfig.variants.find((v) => v.id === id);
    return { ammo: cfg?.magazineSize ?? 0, reserve: cfg?.reserveAmmo ?? 0 };
  };

  const pos = debug?.displayedPos ?? debug?.authoritativePos ?? null;
  const vehicles = debug?.vehicles?.vehicles ?? [];
  const repairable = pos
    ? vehicles
        .filter((v) => v.alive && v.health < v.maxHealth)
        .map((v) => ({
          ...v,
          distance: Math.hypot(v.posX - pos.x, v.posY - pos.y + 1, v.posZ - pos.z),
        }))
        .filter((v) => v.distance <= repairConfig.range)
        .sort((a, b) => a.distance - b.distance)
    : [];

  const isRPG = toolId === 'rpg7' || gadget === 'rpg7';
  const isRepair = toolId === 'repair_tool' || gadget === 'repair_tool';

  return (
    <div className="engineer-hud" data-testid="engineer-hud">
      {isRPG && (
        <div className="engineer-rpg" data-testid="engineer-rpg">
          <div className="engineer-head">
            <strong>RPG-7</strong>
            <span data-testid="rpg-active-variant">弹药：{rpgVariantLabel(activeVariant)}</span>
          </div>
          <div className="engineer-variants" data-testid="rpg-variants">
            {rpgConfig.variantOrder.map((id) => {
              const ammo = variantAmmo(id);
              const active = id === activeVariant;
              return (
                <button
                  key={id}
                  type="button"
                  className={`btn secondary engineer-variant${active ? ' active' : ''}`}
                  data-testid={`rpg-variant-${id}`}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => onSelectVariant?.(id)}
                >
                  {rpgVariantLabel(id)} {ammo.ammo}/{ammo.reserve}
                </button>
              );
            })}
          </div>
          <div className="engineer-rpg-status" data-testid="rpg-ammo-status">
            当前 {variantAmmo(activeVariant).ammo} 发 · 备弹 {variantAmmo(activeVariant).reserve} · 冷却{' '}
            {(tool?.cooldown ?? 0).toFixed(1)}s
          </div>
          <p className="hint">G 发射 · R 装填 · V 切换弹药</p>
        </div>
      )}
      {isRepair && (
        <div className="engineer-repair" data-testid="engineer-repair">
          <div className="engineer-head">
            <strong>{repairConfig.name}</strong>
            <span data-testid="repair-tool-status">
              范围 {repairConfig.range.toFixed(1)} m · {repairConfig.ratePerSecond} HP/s
            </span>
          </div>
          {tool && tool.targetMaxHealth > 0 && (
            <div className="engineer-repair-progress" data-testid="repair-progress">
              维修目标 #{tool.targetId > 0 ? tool.targetId : '结构'} · {tool.targetHealth}/
              {tool.targetMaxHealth}
            </div>
          )}
          {repairable.length > 0 ? (
            <div className="engineer-repair-targets" data-testid="repair-targets">
              {repairable.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="btn secondary"
                  data-testid={`repair-vehicle-${v.id}`}
                  onClick={() => onRepairVehicle?.(v.id)}
                >
                  维修 {vehicleTypeLabel(v.type)} #{v.id}（{v.health}/{v.maxHealth}）
                </button>
              ))}
            </div>
          ) : (
            <p className="muted" data-testid="repair-no-target">
              附近没有需要维修的载具
            </p>
          )}
          <p className="hint">按住 G 或点击维修按钮（服务器校验范围/速率/目标）</p>
        </div>
      )}
      {notice && (
        <p className="error engineer-notice" data-testid="engineer-notice">
          {toolRejectReasonLabel(notice)}
        </p>
      )}
    </div>
  );
}
