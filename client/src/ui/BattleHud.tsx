import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { GameSessionDebug } from '../net/game-client';
import { buildHudModel } from './hud-model';
import { MatchHud } from './MatchHud';
import { MedicalHud } from './MedicalHud';
import { SquadHud } from './SquadHud';
import { ChatHud } from './ChatHud';
import { MarkerHud } from './MarkerHud';
import { VoiceSocialHud } from '../voice/VoiceSocialHud';
import { BeaconHud } from './BeaconHud';

export interface BattleHudProps {
  debug: GameSessionDebug | null;
  visible?: boolean;
  onRespawn?: (spawnId: string) => void;
  onSquadAction?: (action: number, squadId?: string) => void;
  onBeaconRequest?: (action: number) => void;
  onMedicalAction?: (action: number, targetId?: number) => void;
  onChatSend?: (channel: number, text: string) => void;
  onPlaceMarker?: (markerType: number, scope: number) => void;
  onDeleteMarker?: (markerId: number) => void;
}

function Crosshair({ model }: { model: NonNullable<ReturnType<typeof buildHudModel>> }) {
  const c = model.crosshair;
  if (!c.visible) return null;
  const style = {
    '--gap': `${c.gapPx}px`,
    '--len': `${c.lengthPx}px`,
    '--crosshair-color': c.color,
  } as CSSProperties;
  return (
    <div
      className={`hud-crosshair${c.hit ? ' hit' : ''}${c.kill ? ' kill' : ''}${c.damage ? ' damage' : ''}`}
      data-testid="hud-crosshair"
      data-gap={c.gapPx}
      data-ads={c.ads ? 'true' : 'false'}
      style={style}
    >
      <span className="ch-line ch-top" />
      <span className="ch-line ch-bottom" />
      <span className="ch-line ch-left" />
      <span className="ch-line ch-right" />
      <span className="ch-dot" />
      {c.hit && (
        <span className="ch-hit" data-testid="hud-hit-marker" data-headshot={c.headshot ? 'true' : 'false'} data-kill={c.kill ? 'true' : 'false'}>
          {c.kill ? '击杀' : c.headshot ? '爆头' : '命中'}
        </span>
      )}
      {c.damage && <span className="ch-damage-ring" data-testid="hud-damage-flash" />}
    </div>
  );
}

/**
 * 基础战斗 HUD（DOM/DOM overlay，数据全部来自 10Hz 节流的服务器快照/事件）。
 * 世界空间标记/名牌由 Three.js 层渲染（见 render/world-markers.ts）。
 */
export function BattleHud({
  debug,
  visible = true,
  onRespawn,
  onSquadAction,
  onBeaconRequest,
  onMedicalAction,
  onChatSend,
  onPlaceMarker,
  onDeleteMarker,
}: BattleHudProps) {
  if (!visible) return null;
  const model = buildHudModel(debug);
  if (!model) return null;
  const { vitals, weapon, classInfo, match, crosshair } = model;
  const content = (
    <div className="battle-hud" data-testid="battle-hud">
      <div className="hud-top">
        {match && (
          <div className="hud-objectives" data-testid="hud-objectives">
            <h3>据点</h3>
            <ul>
              {match.points.map((p) => (
                <li key={p.id} data-testid={`hud-point-${p.id}`} data-owner={p.owner} data-locked={p.spawnLocked ? 'true' : 'false'}>
                  <div className="hud-point-head">
                    <strong>{p.id}</strong>
                    <span>{p.ownerLabel}</span>
                    {p.progressTeam !== 0 && <span>（{p.progressTeamLabel}占领中）</span>}
                    {p.spawnLocked && <span className="hud-lock">重生锁定</span>}
                  </div>
                  <div className="hud-progress" role="progressbar" aria-valuenow={Math.round(p.progressPercent)} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${p.progressPercent}%` }} />
                  </div>
                  <span className="hud-point-pct" data-testid={`hud-point-${p.id}-progress`}>
                    {(p.progress * 100).toFixed(0)}%
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="hud-match-panel">
          <MatchHud match={match?.raw ?? null} onRespawn={onRespawn} />
          <MedicalHud debug={debug} onMedicalAction={onMedicalAction} />
          <SquadHud debug={debug} onSquadAction={onSquadAction} />
          <BeaconHud debug={debug} onBeaconRequest={onBeaconRequest} />
        </div>
      </div>

      <div className="hud-center">
        <Crosshair model={model} />
      </div>

      {model.announcement && (
        <div className="hud-announcement" data-testid="hud-announcement">
          {model.announcement.text}
        </div>
      )}

      <div className="hud-bottom">
        <div className="hud-vitals" data-testid="hud-vitals">
          <div className="hud-bar-row">
            <span>生命</span>
            <div className="hud-bar health">
              <span data-testid="hud-health-bar" style={{ width: `${vitals.healthPercent}%` }} />
            </div>
            <strong data-testid="hud-health">{vitals.health}</strong>
          </div>
          <div className="hud-bar-row">
            <span>护甲</span>
            <div className="hud-bar armor">
              <span data-testid="hud-armor-bar" style={{ width: `${vitals.armorPercent}%` }} />
            </div>
            <strong data-testid="hud-armor">{vitals.armor}</strong>
          </div>
          <p className="hint" data-testid="hud-alive">
            {vitals.dead ? '已阵亡' : debug?.medical?.downed ? '倒地' : '存活'}
          </p>
        </div>

        <div className="hud-weapon" data-testid="hud-weapon">
          {classInfo && (
            <div
              className="hud-class"
              data-testid="hud-class"
              data-class-id={classInfo.id}
              data-captain={classInfo.isCaptain ? 'true' : 'false'}
              style={{ borderColor: classInfo.color }}
            >
              <span className="hud-class-swatch" style={{ background: classInfo.color }} />
              <strong data-testid="hud-class-label">{classInfo.label}</strong>
              {classInfo.isCaptain && (
                <span className="hud-captain" data-testid="hud-captain">
                  房间队长
                </span>
              )}
              <span className="hud-bandages" data-testid="hud-bandages">
                {debug?.medical
                  ? `绷带 ${debug.medical.bandages}/${debug.medical.maxBandages}`
                  : `绷带 ${classInfo.bandages}`}
              </span>
              {!classInfo.applied && (
                <span className="hud-loadout-pending" data-testid="hud-loadout-pending">
                  下次重生生效
                </span>
              )}
            </div>
          )}
          <div className="hud-weapon-name" data-testid="hud-weapon-name">{weapon.name}</div>
          <div className="hud-ammo" data-testid="hud-ammo">
            <strong>{weapon.ammo}</strong> / {weapon.reserve}
          </div>
          <div className="hud-flags" data-testid="hud-weapon-flags">
            {weapon.reloading && <span data-testid="hud-reload">换弹中</span>}
            {weapon.switching && <span data-testid="hud-switching">切枪中</span>}
            {weapon.ads && <span data-testid="hud-ads">开镜</span>}
            {!weapon.reloading && !weapon.switching && !weapon.ads && <span>就绪</span>}
          </div>
        </div>

        <div className="hud-score" data-testid="hud-score">
          <span>击杀 <strong data-testid="hud-kills">{model.kills}</strong></span>
          <span>死亡 <strong data-testid="hud-deaths">{model.deaths}</strong></span>
          <span>得分 <strong data-testid="hud-points">{model.score}</strong></span>
          <span data-testid="hud-hit-text">{model.hitText}</span>
        </div>
      </div>

      <ul className="hud-feed" data-testid="hud-feed">
        {model.feed.map((entry) => (
          <li key={entry.id} data-testid={`hud-feed-${entry.id}`} data-kind={entry.kind} className={entry.important ? 'important' : ''}>
            {entry.text}
          </li>
        ))}
      </ul>

      <div className="hud-social">
        <VoiceSocialHud debug={debug} />
        <MarkerHud debug={debug} onPlace={onPlaceMarker} onDelete={onDeleteMarker} />
        <ChatHud debug={debug} onSend={onChatSend} />
      </div>

      <div className="hud-debug-meta" data-testid="hud-meta">
        更新 {model.updateIntervalMs}ms · 准星间距 {crosshair.gapPx}px
      </div>
    </div>
  );
  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
}
