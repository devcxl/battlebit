import * as THREE from 'three';
import { AuthorityFlags, MarkerScope, MarkerType, type BeaconState, type MarkerState, type MatchState } from '../protocol';
import type { RenderEntity } from './interpolation';

export type WorldMarkerKind = 'nameplate' | 'controlPoint' | 'squad' | 'ping' | 'beacon';

export interface WorldMarkerPos {
  x: number;
  y: number;
  z: number;
}

export interface WorldMarker {
  key: string;
  kind: WorldMarkerKind;
  id: string;
  pos: WorldMarkerPos;
  text: string;
  subtext: string;
  team: number;
  health?: number;
  armor?: number;
  dead?: boolean;
  progress?: number;
  spawnLocked?: boolean;
  distance?: number;
  markerType?: number;
  markerScope?: number;
  expireTick?: number;
  remainingSeconds?: number;
  markerBonus?: boolean;
}

export interface SquadMarkerInput {
  id: string;
  pos: WorldMarkerPos;
  text?: string;
  team?: number;
}

export interface ComputeWorldMarkersOptions {
  entities: RenderEntity[];
  localId?: number | null;
  localTeam?: number;
  match?: MatchState | null;
  origin?: WorldMarkerPos | null;
  squadMarkers?: SquadMarkerInput[];
  markerState?: MarkerState | null;
  beaconState?: BeaconState | null;
}

const TEAM_BLUE = 1;
const TEAM_RED = 2;

function teamName(team: number): string {
  if (team === TEAM_BLUE) return '蓝队';
  if (team === TEAM_RED) return '红队';
  return '中立';
}

function ownerName(owner: number): string {
  if (owner === TEAM_BLUE) return '蓝方';
  if (owner === TEAM_RED) return '红方';
  return '中立';
}

function distance2D(a: WorldMarkerPos, b: WorldMarkerPos): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function markerTypeName(type: number): string {
  switch (type) {
    case MarkerType.Enemy:
      return '敌情';
    case MarkerType.Location:
      return '地点';
    case MarkerType.Attack:
      return '进攻';
    case MarkerType.Defend:
      return '防守';
    default:
      return '标记';
  }
}

export function markerScopeName(scope: number): string {
  return scope === MarkerScope.Squad ? '小队' : '队伍';
}

/**
 * Pure world-space marker/nameplate model. Entities come from the T12
 * interpolation output, so marker positions follow the same interpolated
 * poses; AOI enter/leave naturally adds/removes entity markers. Renderers
 * (Three.js Sprites) must not mutate this data.
 */
export function computeWorldMarkers(options: ComputeWorldMarkersOptions): WorldMarker[] {
  const markers: WorldMarker[] = [];
  const localId = options.localId ?? null;
  const origin = options.origin ?? null;
  const localTeam = options.localTeam ?? options.match?.team ?? 0;

  for (const entity of options.entities) {
    if (localId !== null && entity.id === localId) continue;
    const dead = (entity.flags & AuthorityFlags.Dead) !== 0 || entity.health === 0;
    const isVehicle = (entity.anim & 0x80) !== 0;
    const pos = {
      x: entity.pos.x,
      y: entity.pos.y + (isVehicle ? 2.7 : 2.05),
      z: entity.pos.z,
    };
    const friendly = localTeam !== 0 && entity.team === localTeam;
    const label = isVehicle ? '载具' : friendly ? '队友' : '敌人';
    const subParts = [`${teamName(entity.team)}`, `HP ${entity.health}`];
    if (entity.armor > 0) subParts.push(`甲 ${entity.armor}`);
    if (dead) subParts.push('阵亡');
    markers.push({
      key: `nameplate:${entity.id}`,
      kind: 'nameplate',
      id: String(entity.id),
      pos,
      text: `${label} #${entity.id}`,
      subtext: subParts.join(' · '),
      team: entity.team,
      health: entity.health,
      armor: entity.armor,
      dead: dead || undefined,
      distance: origin ? distance2D(origin, pos) : undefined,
    });
  }

  if (options.match) {
    for (const point of options.match.points) {
      const pos = { x: point.posX, y: point.posY + 3.6, z: point.posZ };
      markers.push({
        key: `cp:${point.id}`,
        kind: 'controlPoint',
        id: point.id,
        pos,
        text: `${point.id}${point.name && point.name !== point.id ? ` ${point.name}` : ''}`,
        subtext: `${ownerName(point.owner)} · ${(point.progress * 100).toFixed(0)}%${
          point.spawnLocked ? ' · 重生锁定' : ''
        }`,
        team: point.owner,
        progress: point.progress,
        spawnLocked: point.spawnLocked,
        distance: origin ? distance2D(origin, pos) : undefined,
      });
    }
  }

  // Squad marker placeholder: structure is ready for T-squad; empty until the
  // squad system supplies markers.
  for (const squad of options.squadMarkers ?? []) {
    const pos = { ...squad.pos };
    markers.push({
      key: `squad:${squad.id}`,
      kind: 'squad',
      id: squad.id,
      pos,
      text: squad.text ?? '小队标记',
      subtext: '小队',
      team: squad.team ?? localTeam,
      distance: origin ? distance2D(origin, pos) : undefined,
    });
  }

  // T28 squad spawn beacons: all active beacons are visible to every client
  // (enemies can destroy them), with team/HP/expiry and distance.
  const beaconState = options.beaconState ?? null;
  if (beaconState) {
    for (const b of beaconState.beacons) {
      const pos = { x: b.posX, y: b.posY + 2.2, z: b.posZ };
      const healthPct = b.maxHealth > 0 ? Math.max(0, Math.min(100, (b.health / b.maxHealth) * 100)) : 0;
      const remaining = b.remainingMs > 0 ? ` · 剩余 ${Math.ceil(b.remainingMs / 1000)}s` : '';
      markers.push({
        key: `beacon:${b.id}`,
        kind: 'beacon',
        id: b.id,
        pos,
        text: `信标 ${b.id}`,
        subtext: `${teamName(b.team)} · HP ${b.health}/${b.maxHealth}${remaining}`,
        team: b.team,
        health: healthPct,
        remainingSeconds: b.remainingMs > 0 ? Math.ceil(b.remainingMs / 1000) : undefined,
        distance: origin ? distance2D(origin, pos) : undefined,
      });
    }
  }

  // T29 authoritative world markers (pings): server already filters by team /
  // squad visibility; the client also hides locally expired markers.
  const markerState = options.markerState ?? null;
  if (markerState) {
    for (const marker of markerState.markers) {
      if (marker.expireTick <= markerState.tick) continue;
      const remainingTicks = Math.max(0, marker.expireTick - markerState.tick);
      const remainingSeconds = Math.max(0, Math.ceil(remainingTicks / 60));
      const pos = { x: marker.posX, y: marker.posY + 1.2, z: marker.posZ };
      markers.push({
        key: `ping:${marker.id}`,
        kind: 'ping',
        id: String(marker.id),
        pos,
        text: `${markerTypeName(marker.type)}${marker.bonus ? ' [侦察加成]' : ''} · 玩家#${marker.ownerId}`,
        subtext: `${markerScopeName(marker.scope)}${marker.squadId && marker.scope === MarkerScope.Squad ? ` ${marker.squadId}` : ''} · ${remainingSeconds}s`,
        markerBonus: Boolean(marker.bonus),
        team: marker.team,
        markerType: marker.type,
        markerScope: marker.scope,
        expireTick: marker.expireTick,
        remainingSeconds,
        distance: origin ? distance2D(origin, pos) : undefined,
      });
    }
  }

  return markers;
}

export interface MarkerTextureFactory {
  (marker: WorldMarker): THREE.Texture;
}

function markerColor(team: number): string {
  if (team === TEAM_BLUE) return '#3b82f6';
  if (team === TEAM_RED) return '#ef4444';
  return '#9ca3af';
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function defaultTextureFactory(marker: WorldMarker): THREE.Texture {
  try {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const color = markerColor(marker.team);
        if (marker.kind === 'nameplate') {
          // V2：世界名牌收敛为“小队伍点 + 细血条”，不再绘制文字/大底板。
          canvas.width = 128;
          canvas.height = 40;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = color;
          ctx.strokeStyle = 'rgba(8, 12, 16, 0.7)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (marker.team === TEAM_RED) {
            ctx.moveTo(64, 4);
            ctx.lineTo(75, 13);
            ctx.lineTo(64, 22);
            ctx.lineTo(53, 13);
            ctx.closePath();
          } else {
            ctx.arc(64, 13, 7, 0, Math.PI * 2);
          }
          ctx.fill();
          ctx.stroke();
          if (marker.health !== undefined) {
            const pct = Math.max(0, Math.min(100, marker.health));
            const bw = 54;
            ctx.fillStyle = 'rgba(8, 12, 16, 0.72)';
            drawRoundRect(ctx, 64 - bw / 2, 26, bw, 6, 3);
            ctx.fill();
            ctx.fillStyle = pct > 35 ? '#5fe08e' : '#ff5a5a';
            drawRoundRect(ctx, 64 - bw / 2, 26, Math.max(2, (bw * pct) / 100), 6, 3);
            ctx.fill();
          }
          const texture = new THREE.CanvasTexture(canvas);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.needsUpdate = true;
          return texture;
        }
        if (marker.kind === 'controlPoint') {
          canvas.width = 96;
          canvas.height = 96;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.beginPath();
          ctx.arc(48, 36, 22, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(8, 12, 16, 0.6)';
          ctx.fill();
          ctx.lineWidth = 3;
          ctx.strokeStyle = color;
          ctx.stroke();
          ctx.fillStyle = '#f2f7ff';
          ctx.font = 'bold 24px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(marker.id.slice(0, 2), 48, 37);
          const pct = Math.max(0, Math.min(100, (marker.progress ?? 0) * 100));
          ctx.fillStyle = 'rgba(8, 12, 16, 0.65)';
          drawRoundRect(ctx, 26, 64, 44, 5, 2.5);
          ctx.fill();
          ctx.fillStyle = color;
          drawRoundRect(ctx, 26, 64, Math.max(2, (44 * pct) / 100), 5, 2.5);
          ctx.fill();
          const texture = new THREE.CanvasTexture(canvas);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.needsUpdate = true;
          return texture;
        }
        canvas.width = 160;
        canvas.height = 44;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const short =
          marker.kind === 'beacon'
            ? `信标 ${Math.round(marker.health ?? 100)}%`
            : marker.kind === 'ping'
              ? `${markerTypeName(marker.markerType ?? 0)}${marker.remainingSeconds ? ` ${marker.remainingSeconds}s` : ''}`
              : marker.text.slice(0, 12);
        ctx.fillStyle = 'rgba(8, 12, 16, 0.58)';
        drawRoundRect(ctx, 4, 8, 148, 28, 6);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillRect(4, 8, 4, 28);
        ctx.fillStyle = '#eaf2ff';
        ctx.font = 'bold 15px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(short.slice(0, 14), 16, 23);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        return texture;
      }
    }
  } catch {
    // Fall through to a tiny DataTexture when canvas 2D is unavailable.
  }
  const data = new Uint8Array([255, 255, 255, 255]);
  const texture = new THREE.DataTexture(data, 1, 1);
  texture.needsUpdate = true;
  return texture;
}

function signatureOf(marker: WorldMarker): string {
  return [
    marker.kind,
    marker.text,
    marker.subtext,
    marker.team,
    marker.health ?? '',
    marker.armor ?? '',
    marker.progress ?? '',
    marker.spawnLocked ? '1' : '0',
    marker.markerType ?? '',
    marker.markerScope ?? '',
    marker.remainingSeconds ?? '',
  ].join('|');
}

interface MarkerEntry {
  sprite: THREE.Sprite;
  texture: THREE.Texture;
  signature: string;
}

const MARKER_SCALE: Record<WorldMarkerKind, [number, number]> = {
  nameplate: [0.5, 0.16],
  controlPoint: [1.0, 1.0],
  squad: [1.35, 0.38],
  ping: [1.45, 0.4],
  beacon: [1.5, 0.42],
};

// #207：世界空间名牌/标记按距离收敛为近似恒定屏幕尺寸，近距离淡出/隐藏，
// 避免贴脸队友名牌放大成巨型横幅遮挡中心视野。
const MARKER_REFERENCE_DISTANCE = 14;
const MARKER_MAX_SCALE = 1.6;
const MARKER_MIN_SCALE = 0.12;
const MARKER_NEAR_HIDE_DISTANCE = 1.5;

function markerPresentation(
  distance?: number,
  dead = false,
): { scale: number; opacity: number; visible: boolean } {
  if (typeof distance !== 'number' || !Number.isFinite(distance)) {
    return { scale: 1, opacity: dead ? 0 : 1, visible: !dead };
  }
  const d = Math.max(distance, 0.01);
  const scale = Math.min(MARKER_MAX_SCALE, Math.max(MARKER_MIN_SCALE, d / MARKER_REFERENCE_DISTANCE));
  const fade = Math.max(0.18, Math.min(1, (d - 1.2) / 2.4));
  return {
    scale,
    opacity: dead ? 0 : 0.9 * fade,
    visible: !dead && d >= MARKER_NEAR_HIDE_DISTANCE,
  };
}

export interface WorldMarkersDebug {
  active: number;
  nameplates: number;
  controlPoints: number;
  squads: number;
  pings: number;
  beacons: number;
  created: number;
  removed: number;
  textureUpdates: number;
  entries: Array<{ key: string; kind: WorldMarkerKind; text: string; pos: WorldMarkerPos }>;
}

/**
 * Three.js world-space marker/nameplate layer using pooled-by-key Sprites.
 * Positions are updated from interpolated entity/control-point data every
 * frame; AOI enter/leave creates/removes Sprites and disposes their textures.
 * React state is never touched here.
 */
export class WorldMarkersView {
  readonly group = new THREE.Group();
  private readonly textureFactory: MarkerTextureFactory;
  private readonly entries = new Map<string, MarkerEntry>();
  private created = 0;
  private removed = 0;
  private textureUpdates = 0;

  constructor(options: { textureFactory?: MarkerTextureFactory } = {}) {
    this.group.name = 'world-markers';
    this.textureFactory = options.textureFactory ?? defaultTextureFactory;
  }

  update(markers: WorldMarker[]): void {
    const seen = new Set<string>();
    for (const marker of markers) {
      if (seen.has(marker.key)) continue;
      seen.add(marker.key);
      const signature = signatureOf(marker);
      let entry = this.entries.get(marker.key);
      if (!entry) {
        const texture = this.textureFactory(marker);
        const material = new THREE.SpriteMaterial({
          map: texture,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(material);
        const [w, h] = MARKER_SCALE[marker.kind];
        const presentation = markerPresentation(marker.distance, marker.dead);
        sprite.scale.set(w * presentation.scale, h * presentation.scale, 1);
        material.opacity = presentation.opacity;
        sprite.center.set(0.5, 0);
        sprite.renderOrder = 1000;
        sprite.userData = { markerKey: marker.key, markerKind: marker.kind };
        sprite.name = `marker:${marker.key}`;
        this.group.add(sprite);
        entry = { sprite, texture, signature };
        this.entries.set(marker.key, entry);
        this.created += 1;
      } else if (entry.signature !== signature) {
        const next = this.textureFactory(marker);
        const material = entry.sprite.material as THREE.SpriteMaterial;
        material.map = next;
        material.needsUpdate = true;
        entry.texture.dispose();
        entry.texture = next;
        entry.signature = signature;
        this.textureUpdates += 1;
      }
      const [w, h] = MARKER_SCALE[marker.kind];
      const presentation = markerPresentation(marker.distance, marker.dead);
      entry.sprite.position.set(marker.pos.x, marker.pos.y, marker.pos.z);
      entry.sprite.scale.set(w * presentation.scale, h * presentation.scale, 1);
      (entry.sprite.material as THREE.SpriteMaterial).opacity = presentation.opacity;
      entry.sprite.visible = presentation.visible;
      entry.sprite.userData.text = marker.text;
      entry.sprite.userData.team = marker.team;
    }

    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (seen.has(key)) continue;
      this.removeEntry(key, entry);
    }
  }

  private removeEntry(key: string, entry: MarkerEntry): void {
    this.group.remove(entry.sprite);
    const material = entry.sprite.material as THREE.SpriteMaterial;
    material.dispose();
    entry.texture.dispose();
    this.entries.delete(key);
    this.removed += 1;
  }

  getDebug(): WorldMarkersDebug {
    let nameplates = 0;
    let controlPoints = 0;
    let squads = 0;
    let pings = 0;
    let beacons = 0;
    const entries: WorldMarkersDebug['entries'] = [];
    for (const [key, entry] of this.entries) {
      const kind = entry.sprite.userData.markerKind as WorldMarkerKind;
      if (kind === 'nameplate') nameplates += 1;
      else if (kind === 'controlPoint') controlPoints += 1;
      else if (kind === 'ping') pings += 1;
      else if (kind === 'beacon') beacons += 1;
      else squads += 1;
      entries.push({
        key,
        kind,
        text: String(entry.sprite.userData.text ?? ''),
        pos: {
          x: entry.sprite.position.x,
          y: entry.sprite.position.y,
          z: entry.sprite.position.z,
        },
      });
    }
    return {
      active: this.entries.size,
      nameplates,
      controlPoints,
      squads,
      pings,
      beacons,
      created: this.created,
      removed: this.removed,
      textureUpdates: this.textureUpdates,
      entries,
    };
  }

  dispose(): void {
    for (const [key, entry] of Array.from(this.entries.entries())) {
      this.removeEntry(key, entry);
    }
    this.group.removeFromParent();
  }
}
