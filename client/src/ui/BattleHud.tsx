import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { GameSessionDebug } from '../net/game-client';
import { buildHudDisclosure, buildHudModel } from './hud-model';
import { MatchHud } from './MatchHud';
import { MedicalHud } from './MedicalHud';
import { SquadHud } from './SquadHud';
import { ChatHud } from './ChatHud';
import { MarkerHud } from './MarkerHud';
import { VoiceSocialHud } from '../voice/VoiceSocialHud';
import { BeaconHud } from './BeaconHud';
import { getWeaponByNumericId } from '../combat/weapons';

export interface BattleHudProps {
  debug: GameSessionDebug | null;
  visible?: boolean;
  /** 小窗口/短屏紧凑模式：默认折叠非核心面板。 */
  compact?: boolean;
  /** 非核心场景面板是否展开；compact 下默认收起。 */
  panelsOpen?: boolean;
  /** 左侧场景化面板（载具/工兵/放置物/特殊/侦察），由 RoomView 传入。 */
  extra?: ReactNode;
  /** 紧凑折叠时仍需显示的紧急场景面板（如靠近/乘坐载具）。 */
  criticalExtra?: ReactNode;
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
      className={`hud-crosshair${c.hit ? ' hit' : ''}${c.hit && c.headshot ? ' headshot' : ''}${c.kill ? ' kill' : ''}${c.damage ? ' damage' : ''}`}
      data-testid="hud-crosshair"
      data-gap={c.gapPx}
      data-ads={c.ads ? 'true' : 'false'}
      data-hit={c.hit ? 'true' : 'false'}
      data-headshot={c.hit && c.headshot ? 'true' : 'false'}
      data-kill={c.kill ? 'true' : 'false'}
      style={style}
    >
      <span className="ch-line ch-top" />
      <span className="ch-line ch-bottom" />
      <span className="ch-line ch-left" />
      <span className="ch-line ch-right" />
      <span className="ch-dot" />
      {c.hit && (c.kill || c.headshot) && (
        <span className="ch-hit-ring" data-testid="hud-hit-ring" aria-hidden="true" />
      )}
      {c.hit && (
        <span
          className="ch-hit"
          data-testid="hud-hit-marker"
          data-headshot={c.headshot ? 'true' : 'false'}
          data-kill={c.kill ? 'true' : 'false'}
        >
          {c.kill ? '击杀' : c.headshot ? '爆头' : '命中'}
        </span>
      )}
      {c.damage && <span className="ch-damage-ring" data-testid="hud-damage-flash" />}
      {c.damageAngleDeg !== null && (
        <span
          className="ch-damage-arc"
          data-testid="hud-damage-arc"
          data-angle={Math.round(c.damageAngleDeg)}
          style={{ transform: `rotate(${c.damageAngleDeg}deg)` }}
        />
      )}
    </div>
  );
}

interface HudSectionProps {
  title: string;
  testId: string;
  toggleTestId: string;
  className?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

/** 可折叠场景面板：标题 + 展开/收起按钮，保留内容挂载与状态。 */
function HudSection({
  title,
  testId,
  toggleTestId,
  className = '',
  defaultOpen = true,
  children,
}: HudSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = `${testId}-body`;
  return (
    <section className={`hud-panel ${className}`} data-testid={testId} data-open={open ? 'true' : 'false'}>
      <div className="hud-section-head">
        <h3>{title}</h3>
        <button
          type="button"
          className="hud-collapse-btn"
          data-testid={toggleTestId}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? '收起' : '展开'}
        </button>
      </div>
      <div id={bodyId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/**
 * 基础战斗 HUD（DOM overlay，数据全部来自 10Hz 节流的服务器快照/事件）。
 * V2 极简布局：左下生命/护甲、右下弹药/武器、顶部极简票数/计时/据点、
 * 目标方向、击杀播报与受击反馈；其余场景面板按需/通过角落图标或 Esc 菜单展开。
 * 世界空间标记/名牌由 Three.js 层渲染（见 render/world-markers.ts）。
 */
function modeNoteFor(mapId: string | undefined): string {
  if (mapId === 'training-400m') return '训练场';
  if (mapId === 'saltline-2km') return '征服 2km';
  return '占点削票';
}

function feedText(text: string): string {
  return text.replace(/，等待救援$/, '');
}

export function BattleHud({
  debug,
  visible = true,
  compact = false,
  panelsOpen = true,
  extra,
  criticalExtra,
  onRespawn,
  onSquadAction,
  onBeaconRequest,
  onMedicalAction,
  onChatSend,
  onPlaceMarker,
  onDeleteMarker,
}: BattleHudProps) {
  const [socialOpen, setSocialOpen] = useState(false);
  const [panelOverrides, setPanelOverrides] = useState<Record<string, boolean>>({});
  const [selectedObjectiveId, setSelectedObjectiveId] = useState<string | null>(null);
  const [dismissedAnnouncementId, setDismissedAnnouncementId] = useState<number | null>(null);

  useEffect(() => {
    setSocialOpen(false);
    setPanelOverrides({});
  }, [compact]);

  const announcementId = debug && visible ? buildHudModel(debug, { selectedObjectiveId })?.announcement?.id ?? null : null;
  useEffect(() => {
    if (announcementId === null) return;
    const timer = window.setTimeout(() => setDismissedAnnouncementId(announcementId), 4200);
    return () => window.clearTimeout(timer);
  }, [announcementId]);

  if (!visible) return null;
  const model = buildHudModel(debug, { selectedObjectiveId });
  if (!model) return null;
  const { vitals, weapon, classInfo, match, objectiveDirection } = model;
  const feed = model.feed.slice(-3).reverse();
  const announcement =
    model.announcement && dismissedAnnouncementId !== model.announcement.id ? model.announcement : null;
  const disclosure = buildHudDisclosure(debug);
  const deathRaw = debug?.combat?.deathInfo ?? null;
  const deathInfo = deathRaw
    ? {
        killerLabel:
          deathRaw.actorId === 0
            ? '未知（流血/环境）'
            : deathRaw.actorId === debug?.playerId
              ? '你自己'
              : `玩家#${deathRaw.actorId}`,
        weaponName: deathRaw.weaponNumericId
          ? getWeaponByNumericId(deathRaw.weaponNumericId)?.name
          : undefined,
        headshot: deathRaw.headshot,
      }
    : null;
  const medical = debug?.medical ?? null;
  const medicalCritical = Boolean(medical && (medical.downed || medical.dead));
  const hasCriticalExtra = Boolean(criticalExtra);
  const sideVisible = panelsOpen || medicalCritical || hasCriticalExtra;
  const showMedical = disclosure.medical && (panelsOpen || medicalCritical);
  const showSquad = disclosure.squad && panelsOpen;
  const showBeacon = disclosure.beacon && panelsOpen;
  const sectionOpen = (key: string) => panelOverrides[key] ?? true;
  const toggleSection = (key: string) =>
    setPanelOverrides((prev) => ({ ...prev, [key]: !(prev[key] ?? true) }));

  return (
    <div className="battle-hud" data-testid="battle-hud" data-compact={compact ? 'true' : 'false'}>
      <div className="hud-top">
        <div className="hud-match-panel">
          <MatchHud
            match={match?.raw ?? null}
            onRespawn={onRespawn}
            deathInfo={deathInfo}
            compact
            modeNote={modeNoteFor(debug?.mapId)}
            respawnHint={
              match?.raw?.dead
                ? objectiveDirection
                  ? `点击下方出生点按提示重生；重生后朝 ${objectiveDirection.pointId} 方向前进（${objectiveDirection.distanceText}）`
                  : '点击下方出生点按提示重生；重生后跟随 HUD 目标方向前进'
                : undefined
            }
          />
        </div>
        {match && (
          <div className="hud-objectives" data-testid="hud-objectives" aria-label="据点状态">
            <h3 className="sr-only">据点</h3>
            <ul>
              {match.points.map((p) => (
                <li
                  key={p.id}
                  data-testid={`hud-point-${p.id}`}
                  data-owner={p.owner}
                  data-locked={p.spawnLocked ? 'true' : 'false'}
                  data-target={objectiveDirection?.pointId === p.id ? 'true' : 'false'}
                  data-capturing={p.progressTeam !== 0 ? 'true' : 'false'}
                  className={objectiveDirection?.pointId === p.id ? 'is-target' : undefined}
                >
                  <div className="hud-point-head">
                    <span className={`team-shape owner-${p.owner}`} aria-hidden="true" />
                    <strong>{p.id}</strong>
                    <span className={`owner-label owner-${p.owner} sr-only`}>{p.ownerLabel}</span>
                    {p.progressTeam !== 0 && (
                      <span className="sr-only">（{p.progressTeamLabel}占领中）</span>
                    )}
                    {p.spawnLocked && <span className="hud-lock sr-only">重生锁定</span>}
                  </div>
                  <div
                    className="hud-progress"
                    role="progressbar"
                    aria-valuenow={Math.round(p.progressPercent)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span style={{ width: `${p.progressPercent}%` }} />
                  </div>
                  <span className="hud-point-pct sr-only" data-testid={`hud-point-${p.id}-progress`}>
                    {(p.progress * 100).toFixed(0)}%
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {objectiveDirection && (
          <div
            className="hud-objective-dir"
            data-testid="hud-objective-direction"
            data-point={objectiveDirection.pointId}
            data-angle={Math.round(objectiveDirection.angleDeg)}
            aria-label={`目标朝向：${objectiveDirection.text}，${objectiveDirection.nextAction}`}
          >
            <span
              className="hud-dir-arrow"
              aria-hidden="true"
              style={{ transform: `rotate(${objectiveDirection.angleDeg}deg)` }}
            >
              ↑
            </span>
            <span className="hud-objective-text" data-testid="hud-objective-text">
              {objectiveDirection.text}
            </span>
            <span
              className="hud-objective-progress"
              data-testid="hud-objective-progress"
              title={objectiveDirection.progressText}
            >
              {objectiveDirection.progressPercent.toFixed(0)}%
            </span>
            <span className="hud-objective-next" data-testid="hud-objective-next">
              {objectiveDirection.nextAction}
            </span>
            {match && match.points.length > 1 && (
              <button
                type="button"
                className="hud-objective-cycle"
                data-testid="hud-objective-cycle"
                title="切换推荐目标"
                aria-label="切换推荐目标"
                onClick={() => {
                  const ids = match.points.map((p) => p.id);
                  const index = ids.indexOf(objectiveDirection.pointId);
                  setSelectedObjectiveId(ids[(index + 1) % ids.length] ?? null);
                }}
              >
                ↻
              </button>
            )}
          </div>
        )}
      </div>

      <div className="hud-center">
        <Crosshair model={model} />
        {model.crosshair.damage && (
          <span className="hud-damage-vignette" data-testid="hud-damage-vignette" aria-hidden="true" />
        )}
      </div>

      {announcement && (
        <div className="hud-announcement" data-testid="hud-announcement" key={announcement.id}>
          {announcement.text}
        </div>
      )}

      {sideVisible && (
        <div className="hud-side-left" data-testid="hud-side-left">
          {showMedical && (
            <HudSection
              title="医疗"
              testId="hud-medical-section"
              toggleTestId="hud-medical-toggle"
              defaultOpen={sectionOpen('medical')}
              className="hud-panel-medical"
            >
              <MedicalHud debug={debug} onMedicalAction={onMedicalAction} />
            </HudSection>
          )}
          {showSquad && (
            <HudSection
              title="小队"
              testId="hud-squad-section"
              toggleTestId="hud-squad-toggle"
              defaultOpen={sectionOpen('squad')}
            >
              <SquadHud debug={debug} onSquadAction={onSquadAction} />
            </HudSection>
          )}
          {showBeacon && (
            <HudSection
              title="小队信标"
              testId="hud-beacon-section"
              toggleTestId="hud-beacon-toggle"
              defaultOpen={sectionOpen('beacon')}
            >
              <BeaconHud debug={debug} onBeaconRequest={onBeaconRequest} />
            </HudSection>
          )}
          {panelsOpen ? extra : criticalExtra}
        </div>
      )}

      <div className="hud-bottom">
        <div
          className={`hud-vitals${!vitals.dead && vitals.healthPercent <= 30 ? ' low' : ''}`}
          data-testid="hud-vitals"
          data-low={!vitals.dead && vitals.healthPercent <= 30 ? 'true' : 'false'}
          aria-label="生命与护甲"
        >
          <div className="hud-bar-row hud-vital-health">
            <span className="sr-only">生命</span>
            <strong data-testid="hud-health">{vitals.health}</strong>
            <div className="hud-bar health">
              <span data-testid="hud-health-bar" style={{ width: `${vitals.healthPercent}%` }} />
            </div>
          </div>
          <div className="hud-bar-row hud-vital-armor">
            <span className="sr-only">护甲</span>
            <strong data-testid="hud-armor">{vitals.armor}</strong>
            <div className="hud-bar armor">
              <span data-testid="hud-armor-bar" style={{ width: `${vitals.armorPercent}%` }} />
            </div>
          </div>
          <p className="sr-only" data-testid="hud-alive">
            {vitals.dead ? '已阵亡' : debug?.medical?.downed ? '倒地' : '存活'}
          </p>
          {debug?.input?.restriction && (
            <p className="hint hud-input-restriction" data-testid="hud-input-restriction">
              {debug.input.restriction.label}
            </p>
          )}
        </div>

        <div className="hud-weapon" data-testid="hud-weapon">
          <div className="hud-weapon-top">
            {classInfo && (
              <div
                className="hud-class"
                data-testid="hud-class"
                data-class-id={classInfo.id}
                data-captain={classInfo.isCaptain ? 'true' : 'false'}
              >
                <span className="hud-class-swatch" style={{ background: classInfo.color }} />
                <span data-testid="hud-class-label">{classInfo.label}</span>
                {classInfo.isCaptain && (
                  <span className="hud-captain sr-only" data-testid="hud-captain">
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
          </div>
          <div className="hud-ammo" data-testid="hud-ammo">
            <strong>{weapon.ammo}</strong> / {weapon.reserve}
          </div>
          <div className="hud-flags" data-testid="hud-weapon-flags">
            {weapon.reloading && <span data-testid="hud-reload">换弹中</span>}
            {weapon.switching && <span data-testid="hud-switching">切枪中</span>}
            {weapon.ads && <span data-testid="hud-ads">开镜</span>}
          </div>
          {weapon.reloading && (
            <div
              className="hud-reload-track"
              data-testid="hud-reload-progress"
              data-progress={Math.round(weapon.reloadProgress * 100)}
              aria-hidden="true"
            >
              <span style={{ width: `${Math.round(weapon.reloadProgress * 100)}%` }} />
            </div>
          )}
        </div>

        <div className="hud-score sr-only" data-testid="hud-score">
          <span>击杀 <strong data-testid="hud-kills">{model.kills}</strong></span>
          <span>死亡 <strong data-testid="hud-deaths">{model.deaths}</strong></span>
          <span>得分 <strong data-testid="hud-points">{model.score}</strong></span>
          <span data-testid="hud-hit-text">{model.hitText}</span>
        </div>
      </div>

      <div className="hud-right">
        <ul className="hud-feed" data-testid="hud-feed">
          {feed.map((entry) => (
            <li
              key={entry.id}
              data-testid={`hud-feed-${entry.id}`}
              data-kind={entry.kind}
              className={entry.important ? 'important' : ''}
            >
              {feedText(entry.text)}
            </li>
          ))}
        </ul>

        <div className="hud-social" data-testid="hud-social" data-collapsed={!socialOpen}>
          <div className="hud-social-head">
            <span className="hud-social-title">通讯</span>
            <button
              type="button"
              className="hud-icon-btn hud-social-toggle"
              data-testid="hud-social-toggle"
              aria-expanded={socialOpen}
              aria-controls="hud-social-body"
              aria-label={socialOpen ? '收起通讯' : '展开通讯'}
              title={socialOpen ? '收起通讯' : '通讯'}
              onClick={() => setSocialOpen((v) => !v)}
            >
              {socialOpen ? '×' : '✉'}
            </button>
          </div>
          <div id="hud-social-body" className="hud-social-body" hidden={!socialOpen}>
            <div className="hud-social-inner">
              <div className="hud-subpanel">
                <div className="hud-section-head">
                  <h3>语音</h3>
                  <button
                    type="button"
                    className="hud-collapse-btn"
                    data-testid="hud-voice-toggle"
                    aria-expanded={sectionOpen('voice')}
                    onClick={() => toggleSection('voice')}
                  >
                    {sectionOpen('voice') ? '收起' : '展开'}
                  </button>
                </div>
                <div hidden={!sectionOpen('voice')}>
                  <VoiceSocialHud debug={debug} />
                </div>
              </div>
              <div className="hud-subpanel">
                <div className="hud-section-head">
                  <h3>标记</h3>
                  <button
                    type="button"
                    className="hud-collapse-btn"
                    data-testid="hud-marker-toggle"
                    aria-expanded={sectionOpen('marker')}
                    onClick={() => toggleSection('marker')}
                  >
                    {sectionOpen('marker') ? '收起' : '展开'}
                  </button>
                </div>
                <div hidden={!sectionOpen('marker')}>
                  <MarkerHud debug={debug} onPlace={onPlaceMarker} onDelete={onDeleteMarker} />
                </div>
              </div>
              <div className="hud-subpanel">
                <div className="hud-section-head">
                  <h3>聊天</h3>
                  <button
                    type="button"
                    className="hud-collapse-btn"
                    data-testid="hud-chat-toggle"
                    aria-expanded={sectionOpen('chat')}
                    onClick={() => toggleSection('chat')}
                  >
                    {sectionOpen('chat') ? '收起' : '展开'}
                  </button>
                </div>
                <div hidden={!sectionOpen('chat')}>
                  <ChatHud debug={debug} onSend={onChatSend} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
