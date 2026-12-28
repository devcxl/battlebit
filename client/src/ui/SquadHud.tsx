import { SquadAction } from '../protocol';
import type { GameSessionDebug } from '../net/game-client';
import { buildSquadModel } from './squad-model';

export interface SquadHudProps {
  debug: GameSessionDebug | null;
  onSquadAction?: (action: number, squadId?: string) => void;
}

/**
 * 小队 HUD（8 人小队 + 队长身份）：成员状态/位置/距离/兵种/存活与倒地状态、
 * 同队小队列表与创建/加入/离开操作。全部数据来自服务器 10Hz SquadState。
 */
export function SquadHud({ debug, onSquadAction }: SquadHudProps) {
  const model = buildSquadModel(debug);
  if (!model) return null;
  return (
    <div className="squad-hud" data-testid="squad-hud" data-in-squad={model.inSquad ? 'true' : 'false'}>
      <h3>小队（最多 {model.maxMembers} 人）</h3>
      <p className="hint" data-testid="squad-status">
        {model.inSquad
          ? `当前小队：${model.squadId} · 小队队长：玩家#${model.leaderId} · ${model.teamLabel}`
          : `未加入小队 · ${model.teamLabel}`}
      </p>
      {model.deniedText && (
        <p className="error" role="alert" data-testid="squad-error">
          {model.deniedText}
        </p>
      )}
      <div className="squad-actions">
        {model.canCreate && (
          <button
            type="button"
            className="btn secondary"
            data-testid="squad-create"
            onClick={() => onSquadAction?.(SquadAction.Create)}
          >
            创建小队
          </button>
        )}
        {model.canLeave && (
          <button
            type="button"
            className="btn secondary"
            data-testid="squad-leave"
            onClick={() => onSquadAction?.(SquadAction.Leave)}
          >
            离开小队
          </button>
        )}
      </div>

      {model.inSquad && (
        <ul className="squad-members" data-testid="squad-members">
          {model.members.map((m) => (
            <li
              key={m.playerId}
              data-testid={`squad-member-${m.playerId}`}
              data-leader={m.leader ? 'true' : 'false'}
              data-status={m.status}
              data-self={m.isSelf ? 'true' : 'false'}
            >
              <strong>{m.name}</strong>
              {m.isSelf ? '（你）' : ''}
              {m.leader ? <span className="squad-leader-badge"> 小队队长</span> : null}
              <span> · {m.classLabel}</span>
              <span> · {m.statusText}</span>
              <span> · HP {m.health}</span>
              <span> · 距离 {m.distanceText}</span>
              <span> · 位置 {m.positionText}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="squad-list" data-testid="squad-list">
        <h4>同队小队</h4>
        {model.squads.length === 0 ? (
          <p className="muted" data-testid="squad-list-empty">
            暂无小队，可创建或自动加入
          </p>
        ) : (
          <ul>
            {model.squads.map((s) => (
              <li key={s.id} data-testid={`squad-row-${s.id}`} data-full={s.full ? 'true' : 'false'}>
                <span>
                  {s.id} · 队长 玩家#{s.leaderId} · {s.memberCount}/{s.maxMembers}
                  {s.full ? '（已满）' : ''}
                </span>{' '}
                <button
                  type="button"
                  className="btn secondary"
                  data-testid={`squad-join-${s.id}`}
                  disabled={s.joinDisabled}
                  title={s.full ? '小队已满员' : undefined}
                  onClick={() => onSquadAction?.(SquadAction.Join, s.id)}
                >
                  {s.joinLabel}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
