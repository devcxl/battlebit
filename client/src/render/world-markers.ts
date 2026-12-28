import * as THREE from 'three';
import { AuthorityFlags, type MatchState } from '../protocol';
import type { RenderEntity } from './interpolation';

export type WorldMarkerKind = 'nameplate' | 'controlPoint' | 'squad';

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
  progress?: number;
  spawnLocked?: boolean;
  distance?: number;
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

function defaultTextureFactory(marker: WorldMarker): THREE.Texture {
  try {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = marker.kind === 'controlPoint' ? 88 : 64;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(15,20,26,0.78)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = markerColor(marker.team);
        ctx.fillRect(0, 0, 6, canvas.height);
        ctx.fillStyle = '#e8eef5';
        ctx.font = 'bold 22px system-ui, sans-serif';
        ctx.fillText(marker.text.slice(0, 20), 16, 28);
        ctx.fillStyle = '#b9c6d4';
        ctx.font = '15px system-ui, sans-serif';
        const detail = marker.subtext.slice(0, 30);
        ctx.fillText(detail, 16, 50);
        if (marker.kind === 'nameplate' && marker.health !== undefined) {
          const pct = Math.max(0, Math.min(100, marker.health));
          ctx.fillStyle = '#1c2632';
          ctx.fillRect(16, 56, 220, 5);
          ctx.fillStyle = pct > 30 ? '#43c36a' : '#ff6b6b';
          ctx.fillRect(16, 56, (220 * pct) / 100, 5);
        }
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
  ].join('|');
}

interface MarkerEntry {
  sprite: THREE.Sprite;
  texture: THREE.Texture;
  signature: string;
}

const MARKER_SCALE: Record<WorldMarkerKind, [number, number]> = {
  nameplate: [2.5, 0.62],
  controlPoint: [2.9, 1.0],
  squad: [2.0, 0.55],
};

export interface WorldMarkersDebug {
  active: number;
  nameplates: number;
  controlPoints: number;
  squads: number;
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
        sprite.scale.set(w, h, 1);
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
      entry.sprite.position.set(marker.pos.x, marker.pos.y, marker.pos.z);
      entry.sprite.visible = true;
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
    const entries: WorldMarkersDebug['entries'] = [];
    for (const [key, entry] of this.entries) {
      const kind = entry.sprite.userData.markerKind as WorldMarkerKind;
      if (kind === 'nameplate') nameplates += 1;
      else if (kind === 'controlPoint') controlPoints += 1;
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
