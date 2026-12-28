import type { GameSessionDebug } from '../net/game-client';
import {
  loadSpecialClientConfig,
  specialClassAllowed,
  specialReasonLabel,
} from '../special/config';
import { classShortLabel, gadgetLabel } from '../classes/loadout';

export interface SpecialHudProps {
  debug: GameSessionDebug | null;
  onShield?: (active: boolean) => void;
  onSwing?: (tool: string) => void;
  onGrappleFire?: () => void;
  onGrappleRelease?: () => void;
  onAmmoKitPlace?: (kind: string) => void;
}

const config = loadSpecialClientConfig();

/**
 * T25 special equipment HUD: Riot Shield toggle, Sledge/Pickaxe swing,
 * Grappling Hook fire/release, Ammo Kit placement and authoritative cooldown,
 * use count, active kit and resupply state.
 */
export function SpecialHud({
  debug,
  onShield,
  onSwing,
  onGrappleFire,
  onGrappleRelease,
  onAmmoKitPlace,
}: SpecialHudProps) {
  const special = debug?.special ?? null;
  const classId = special?.classId || debug?.loadout?.classId || '';
  const gadget = special?.gadget || debug?.loadout?.gadget || '';
  const notice = debug?.specialNotice ?? null;
  const canShield =
    specialClassAllowed(classId, config.classes.riot_shield) &&
    gadget === config.riotShield.gadgetId;
  const canMelee =
    specialClassAllowed(classId, config.classes.sledge_hammer) &&
    gadget === config.tools.sledge_hammer?.gadgetId;
  const canGrapple =
    specialClassAllowed(classId, config.classes.grappling_hook) &&
    gadget === config.grapplingHook.gadgetId;
  const shieldActive = Boolean(special?.shieldActive);
  const shieldCooldown = special?.shieldCooldown ?? 0;
  const swingCooldown = special?.swingCooldown ?? 0;
  const grappleActive = Boolean(special?.grappleActive);
  const grappleCooldown = special?.grappleCooldown ?? 0;
  const grappleUses = special?.grappleUses ?? 0;
  const grappleMaxUses = special?.grappleMaxUses ?? config.grapplingHook.maxUses;
  const ammoKitCooldown = special?.ammoKitCooldown ?? 0;
  const ammoKitUses = special?.ammoKitUses ?? 0;
  const ammoKitMaxUses = special?.ammoKitMaxUses ?? 0;
  const activeKits = special?.ammoKits ?? [];
  const canAmmoKit = config.ammoKits.some(
    (kit) =>
      specialClassAllowed(classId, config.classes[kit.id as keyof typeof config.classes] ?? []) &&
      gadget === kit.gadgetId,
  );
  const relevant =
    canShield ||
    canMelee ||
    canGrapple ||
    canAmmoKit ||
    shieldActive ||
    grappleActive ||
    activeKits.length > 0 ||
    Boolean(notice) ||
    (special !== null && special.accepted === false);
  if (!relevant) return null;

  return (
    <div className="special-hud" data-testid="special-hud">
      <div className="special-head">
        <strong>兵种装备</strong>
        <span data-testid="special-state">
          兵种 {classId ? classShortLabel(classId) : '—'} · 装备 {gadget ? gadgetLabel(gadget) : '—'}
        </span>
      </div>
      <div className="special-resources" data-testid="special-resources">
        <span data-testid="special-grenades">
          投掷物 {special?.grenades ?? 0}/{special?.maxGrenades ?? config.defaultGrenades}
        </span>
        {' · '}
        <span data-testid="special-explosives">
          爆炸物 {special?.explosives ?? 0}/{special?.maxExplosives ?? config.defaultExplosives}
        </span>
        {' · '}
        <span data-testid="special-reserve">备弹 {special?.ammoReserve ?? 0}</span>
      </div>
      <div className="special-section" data-testid="special-shield">
        <span>
          防暴盾：{shieldActive ? '持盾中' : '未举起'}
          {shieldCooldown > 0 ? ` · 切换冷却 ${shieldCooldown.toFixed(1)}s` : ''}
          {' '}
          （正面减伤 {Math.round(config.riotShield.frontDamageReduction * 100)}% · 移速 ×
          {config.riotShield.moveSpeedMultiplier}）
        </span>
        <button
          type="button"
          className="btn secondary"
          data-testid="special-btn-shield"
          disabled={!canShield || shieldCooldown > 0.01}
          onClick={() => onShield?.(!shieldActive)}
        >
          {shieldActive ? '收起盾牌' : '举起盾牌'}
        </button>
      </div>
      <div className="special-section" data-testid="special-melee">
        <span>
          近战破坏工具：
          {config.toolOrder.map((id) => config.tools[id]?.displayName ?? id).join(' / ')}
          {swingCooldown > 0 ? ` · 冷却 ${swingCooldown.toFixed(2)}s` : ''}
        </span>
        {config.toolOrder.map((toolId) => {
          const tool = config.tools[toolId];
          return (
            <button
              key={toolId}
              type="button"
              className="btn secondary"
              data-testid={`special-btn-swing-${toolId}`}
              disabled={!canMelee || swingCooldown > 0.001}
              onClick={() => onSwing?.(toolId)}
            >
              {tool?.displayName ?? toolId}
            </button>
          );
        })}
      </div>
      <div className="special-section" data-testid="special-grapple">
        <span>
          抓钩：{grappleActive ? '拉拽中' : '待命'} · 次数 {grappleUses}/{grappleMaxUses}
          {grappleCooldown > 0 ? ` · 冷却 ${grappleCooldown.toFixed(1)}s` : ''}
          {grappleActive
            ? ` · 锚点 (${(special?.grappleAnchorX ?? 0).toFixed(1)}, ${(special?.grappleAnchorY ?? 0).toFixed(1)}, ${(special?.grappleAnchorZ ?? 0).toFixed(1)})`
            : ''}
        </span>
        <button
          type="button"
          className="btn secondary"
          data-testid="special-btn-grapple-fire"
          disabled={!canGrapple || grappleActive || grappleCooldown > 0.01 || grappleUses <= 0}
          onClick={() => onGrappleFire?.()}
        >
          发射抓钩
        </button>
        <button
          type="button"
          className="btn secondary"
          data-testid="special-btn-grapple-release"
          disabled={!grappleActive}
          onClick={() => onGrappleRelease?.()}
        >
          松开抓钩
        </button>
      </div>
      <div className="special-section" data-testid="special-ammokit">
        <span>
          弹药包：
          {special?.ammoKitKind || '—'} · 部署 {ammoKitUses}/{ammoKitMaxUses}
          {ammoKitCooldown > 0 ? ` · 冷却 ${ammoKitCooldown.toFixed(1)}s` : ''}
        </span>
        {config.ammoKits.map((kit) => {
          const allowed =
            specialClassAllowed(classId, config.classes[kit.id as keyof typeof config.classes] ?? []) &&
            gadget === kit.gadgetId;
          return (
            <button
              key={kit.id}
              type="button"
              className="btn secondary"
              data-testid={`special-btn-ammokit-${kit.id}`}
              disabled={!allowed || ammoKitCooldown > 0.01 || ammoKitUses <= 0}
              onClick={() => onAmmoKitPlace?.(kit.id)}
            >
              放置{kit.displayName}
            </button>
          );
        })}
      </div>
      {activeKits.length > 0 && (
        <div className="special-kits" data-testid="special-kits">
          {activeKits.map((kit) => (
            <div key={kit.id} data-testid={`special-kit-${kit.id}`}>
              #{kit.id} {kit.kind} · 次数 {kit.charges}/{kit.maxCharges} · 剩余{' '}
              {Math.ceil(kit.remainingMs / 1000)}s
            </div>
          ))}
        </div>
      )}
      {notice && (
        <p className="special-notice" data-testid="special-notice">
          {notice}
        </p>
      )}
      {special && !special.accepted && (
        <p className="error" role="alert" data-testid="special-rejection">
          装备请求被拒绝：{specialReasonLabel(special.reason)}
        </p>
      )}
    </div>
  );
}
