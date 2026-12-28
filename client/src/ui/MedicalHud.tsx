import { MedicalAction, MedicalActionState, type MedicalState } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';

export interface MedicalHudProps {
  debug: GameSessionDebug | null;
  onMedicalAction?: (action: number, targetId?: number) => void;
}

function formatSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

/**
 * 医疗 HUD（独立组件）：倒地/流血倒计时、放弃、拖拽提示、救起/被救起进度、
 * 绷带数量与自疗、Medic Kit 持续治疗/放置治疗包状态。数据来自服务器 10Hz
 * MedicalState。
 */
export function MedicalHud({ debug, onMedicalAction }: MedicalHudProps) {
  const medical: MedicalState | null | undefined = debug?.medical;
  const loadout = debug?.loadout ?? null;
  if (!debug || !medical) {
    return (
      <div className="medical-hud" data-testid="medical-hud" data-has-state="false">
        <h3>医疗与倒地</h3>
        <p className="hint" data-testid="medical-status">
          等待服务器医疗状态…
        </p>
        <div className="medical-actions">
          <button
            type="button"
            className="btn secondary"
            data-testid="medical-bandage-self"
            onClick={() => onMedicalAction?.(MedicalAction.BandageSelf, 0)}
          >
            绷带自疗 (H +40)
          </button>
          <button
            type="button"
            className="btn secondary"
            data-testid="medical-drag-toggle"
            onClick={() => onMedicalAction?.(MedicalAction.DragToggle, 0)}
          >
            拖拽/释放 (F)
          </button>
        </div>
      </div>
    );
  }

  const classId = loadout?.classId ?? '';
  const isMedic = classId === 'medic';
  const actionProgressPct = Math.round(Math.max(0, Math.min(1, medical.actionProgress)) * 100);
  const revivePct = Math.round(Math.max(0, Math.min(1, medical.reviveProgress)) * 100);
  const statusText = medical.dead
    ? '已阵亡，等待重生'
    : medical.downed
      ? `倒地/流血中，剩余 ${formatSeconds(medical.bleedingRemainingMs)}s`
      : `存活 · HP ${medical.health}/${medical.maxHealth}`;

  return (
    <div
      className="medical-hud"
      data-testid="medical-hud"
      data-has-state="true"
      data-downed={medical.downed ? 'true' : 'false'}
      data-dead={medical.dead ? 'true' : 'false'}
    >
      <h3>医疗与倒地</h3>
      <p className="hint" data-testid="medical-status">
        {statusText}
      </p>

      {medical.downed && (
        <div className="medical-downed" data-testid="medical-downed">
          <p className="error" data-testid="medical-bleed">
            流血倒计时 {formatSeconds(medical.bleedingRemainingMs)}s · 等待队友拖拽与救起
          </p>
          <p className="hint" data-testid="medical-input-restricted">
            倒地状态输入受限：无法开火/移动/自疗（语音与聊天仍可用）
          </p>
          {medical.draggedBy !== 0 && (
            <p className="hint" data-testid="medical-dragged-by">
              正在被玩家#{medical.draggedBy} 拖拽
            </p>
          )}
          {medical.beingRevivedBy !== 0 && (
            <p className="hint" data-testid="medical-being-revived">
              玩家#{medical.beingRevivedBy} 正在救起你（{revivePct}%）
            </p>
          )}
          <div className="medical-progress" data-testid="medical-revive-progress" data-progress={revivePct}>
            <span style={{ width: `${revivePct}%` }} />
          </div>
          <button
            type="button"
            className="btn secondary"
            data-testid="medical-give-up"
            onClick={() => onMedicalAction?.(MedicalAction.GiveUp, 0)}
          >
            放弃治疗 (X) · 扣 1 票
          </button>
        </div>
      )}

      {!medical.dead && !medical.downed && (
        <>
          <div className="medical-bandages" data-testid="medical-bandages">
            绷带 {medical.bandages}/{medical.maxBandages}
            {medical.bandageCooldownMs > 0 && (
              <span data-testid="medical-bandage-cooldown">
                {' '}
                · 冷却 {formatSeconds(medical.bandageCooldownMs)}s
              </span>
            )}
          </div>
          <div className="medical-actions">
            <button
              type="button"
              className="btn secondary"
              data-testid="medical-bandage-self"
              disabled={medical.bandages <= 0 || medical.bandageCooldownMs > 0 || medical.health >= medical.maxHealth}
              onClick={() => onMedicalAction?.(MedicalAction.BandageSelf, 0)}
            >
              绷带自疗 (H +40)
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="medical-drag-toggle"
              onClick={() => onMedicalAction?.(MedicalAction.DragToggle, 0)}
            >
              {medical.draggingTargetId !== 0
                ? `释放拖拽 (F) 玩家#${medical.draggingTargetId}`
                : '拖拽附近倒地队友 (F)'}
            </button>
            <button
              type="button"
              className="btn secondary"
              data-testid="medical-cancel"
              onClick={() => onMedicalAction?.(MedicalAction.Cancel, 0)}
            >
              取消动作
            </button>
          </div>
          {medical.draggingTargetId !== 0 && (
            <p className="hint" data-testid="medical-dragging">
              拖拽中：玩家#{medical.draggingTargetId}（移动速度降低）
            </p>
          )}
          {medical.draggingTargetId === 0 && (
            <p className="hint" data-testid="medical-drag-hint">
              靠近倒地队友按 F 拖拽/释放
            </p>
          )}
          {medical.action === MedicalActionState.Healing && (
            <p className="hint" data-testid="medical-action-progress" data-progress={actionProgressPct}>
              绷带自疗中… {actionProgressPct}%
            </p>
          )}
          {medical.action === MedicalActionState.Reviving && (
            <p className="hint" data-testid="medical-action-progress" data-progress={actionProgressPct}>
              救起玩家#{medical.actionTargetId} 中… {actionProgressPct}%
            </p>
          )}
        </>
      )}

      <div className="medical-kit" data-testid="medical-medic-kit" data-medic={isMedic ? 'true' : 'false'}>
        <h4>Medic Kit（医疗兵专属）</h4>
        {!isMedic && <p className="hint">当前兵种无 Medic Kit</p>}
        {isMedic && (
          <>
            <p className="hint" data-testid="medical-kit-state">
              {medical.medicKitActive
                ? `持续治疗中，剩余 ${formatSeconds(medical.medicKitRemainingMs)}s`
                : medical.medicKitCooldownMs > 0
                  ? `冷却中 ${formatSeconds(medical.medicKitCooldownMs)}s`
                  : '就绪'}
            </p>
            <p className="hint" data-testid="medical-kit-cooldown">
              放置冷却：{formatSeconds(medical.medicKitPlaceCooldownMs)}s
            </p>
            <div className="medical-actions">
              <button
                type="button"
                className="btn secondary"
                data-testid="medical-kit-toggle"
                disabled={!medical.medicKitActive && medical.medicKitCooldownMs > 0}
                onClick={() => onMedicalAction?.(MedicalAction.MedicKitUse, 0)}
              >
                {medical.medicKitActive ? '停止持续治疗 (G)' : '持续治疗 (G)'}
              </button>
              <button
                type="button"
                className="btn secondary"
                data-testid="medical-kit-place"
                disabled={medical.medicKitPlaceCooldownMs > 0}
                onClick={() => onMedicalAction?.(MedicalAction.MedicKitPlace, 0)}
              >
                放置治疗包 (P)
              </button>
            </div>
          </>
        )}
        <ul data-testid="medical-kit-list">
          {medical.kits.map((k) => (
            <li key={k.id} data-testid={`medical-kit-${k.id}`}>
              治疗包 #{k.id} · 队伍 {k.team} · HP {k.health}/{k.maxHealth} · 剩余{' '}
              {formatSeconds(k.remainingMs)}s
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
