import type { GameSessionDebug } from '../net/game-client';
import { getWeaponByNumericId } from '../combat/weapons';
import { classShortLabel, loadoutReasonLabel } from '../classes/loadout';

function fmt(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  return v.toFixed(2);
}

export interface NetPanelProps {
  debug: GameSessionDebug | null;
  /** 调试信息只通过 ?debug=1 或 F3 显式开启；未开启时仍挂载但隐藏，保留诊断数据。 */
  visible: boolean;
}

/** 联机调试信息面板（默认隐藏，仅调试模式可见）。 */
export function NetPanel({ debug, visible }: NetPanelProps) {
  const pos = debug?.displayedPos ?? null;
  const authPos = debug?.authoritativePos ?? null;
  const predPos = debug?.predictedPos ?? null;
  const combat = debug?.combat;
  const hud = combat?.hud;
  const weapon = hud ? getWeaponByNumericId(hud.weaponNumericId) : undefined;
  const hitText =
    combat && combat.hitMarker > 0
      ? combat.hitKilled
        ? '击杀!'
        : combat.hitHeadshot
          ? '爆头命中!'
          : '命中!'
      : combat && combat.damageFlash > 0
        ? '受伤!'
        : '—';

  return (
    <div
      className="net-panel"
      data-testid="net-panel"
      data-debug-visible={visible ? 'true' : 'false'}
      hidden={!visible}
    >
      <h2>联机调试</h2>
      {debug?.queued && (
        <p className="hint" data-testid="net-queue">
          排队中（第 {debug.queuePosition ?? 0} 位）
        </p>
      )}
      <dl data-testid="net-debug">
        <dt>状态</dt>
        <dd data-testid="net-status">{debug?.status ?? 'idle'}</dd>
        <dt>房间 / 玩家 / Tick</dt>
        <dd data-testid="net-tick">
          {debug?.roomId || '—'} · #{debug?.playerId ?? 0} · tick {debug?.serverTick ?? 0}
        </dd>
        <dt>地图</dt>
        <dd data-testid="net-map">{debug?.mapId || '—'}</dd>
        <dt>本地预测位置</dt>
        <dd data-testid="net-local-pos">
          {pos ? `${fmt(pos.x)}, ${fmt(pos.y)}, ${fmt(pos.z)}` : '—'}
        </dd>
        <dt>预测/显示误差</dt>
        <dd data-testid="net-pred-pos">
          {predPos && pos
            ? `${fmt(pos.x - predPos.x)}, ${fmt(pos.y - predPos.y)}, ${fmt(pos.z - predPos.z)}`
            : '—'}
        </dd>
        <dt>服务器权威位置</dt>
        <dd data-testid="net-authority-pos">
          {authPos ? `${fmt(authPos.x)}, ${fmt(authPos.y)}, ${fmt(authPos.z)}` : '—'}
        </dd>
        <dt>延迟 / 未确认</dt>
        <dd data-testid="net-latency">
          {debug?.latencyMs ?? 0} ms · {debug?.pendingInputs ?? 0} 输入
        </dd>
        <dt>Ack / 已发送</dt>
        <dd data-testid="net-ack">
          {debug?.lastProcessedSeq ?? 0} / {debug?.nextSeq ?? 0}
        </dd>
        <dt>纠偏 / 实体</dt>
        <dd data-testid="net-corrections">
          {debug?.corrections ?? 0} 次（最近 {fmt(debug?.lastCorrection)} m） ·{' '}
          {debug?.entities ?? 0} 个实体
        </dd>
        <dt>兵种 / 配装</dt>
        <dd data-testid="net-loadout">
          {debug?.loadout
            ? `${classShortLabel(debug.loadout.classId)} · 绷带 ${debug.loadout.bandages} · 护甲 ${debug.loadout.maxArmor} · ${
                debug.loadout.isCaptain ? '房间队长' : '队员'
              } · ${debug.loadout.applied ? '已生效' : '下次重生生效'}`
            : '—'}
        </dd>
        {debug?.loadout && !debug.loadout.accepted && (
          <dd className="error" role="alert" data-testid="loadout-rejection">
            配装被拒绝：{loadoutReasonLabel(debug.loadout.reason)}
          </dd>
        )}
        <dt>武器 / 弹药</dt>
        <dd data-testid="combat-weapon">
          {hud
            ? `${weapon?.name ?? `#${hud.weaponNumericId}`} · ${hud.ammo}/${hud.reserve}` +
              (hud.reloading ? ' · 换弹中' : '') +
              (hud.switching ? ' · 切枪中' : '') +
              (hud.ads ? ' · 开镜' : '')
            : '—'}
        </dd>
        <dt>生命 / 护甲</dt>
        <dd data-testid="combat-vitals">
          {hud ? `${hud.dead ? '已阵亡' : '存活'} · HP ${hud.health} · 护甲 ${hud.armor}` : '—'}
        </dd>
        <dt>医疗 / 倒地</dt>
        <dd data-testid="net-medical">
          {debug?.medical
            ? `${debug.medical.dead ? '已阵亡' : debug.medical.downed ? '倒地' : '存活'} · HP ${debug.medical.health}/${debug.medical.maxHealth} · 绷带 ${debug.medical.bandages}/${debug.medical.maxBandages}` +
              (debug.medical.draggingTargetId ? ` · 拖拽#${debug.medical.draggingTargetId}` : '') +
              (debug.medical.draggedBy ? ` · 被拖拽#${debug.medical.draggedBy}` : '') +
              (debug.medical.medicKitActive ? ' · 医疗包治疗中' : '')
            : '—'}
        </dd>
        <dt>小队信标</dt>
        <dd data-testid="net-beacon">
          {debug?.beacons
            ? `${debug.beacons.hasActiveBeacon ? `已放置 ${debug.beacons.activeBeaconId}` : '未放置'} · 冷却 ${(debug.beacons.cooldownRemainingMs / 1000).toFixed(1)}s${
                debug.beacons.canPlace ? ' · 可放置' : ''
              }`
            : '—'}
        </dd>
        <dt>命中反馈</dt>
        <dd data-testid="combat-hit">{hitText}</dd>
        <dt>击杀 / 死亡</dt>
        <dd data-testid="combat-score">
          {hud ? `${hud.kills} / ${hud.deaths}` : '—'}
        </dd>
        <dt>播报</dt>
        <dd data-testid="combat-feed">
          {debug?.feed?.length ? debug.feed[debug.feed.length - 1].text : '—'}
        </dd>
      </dl>
    </div>
  );
}
