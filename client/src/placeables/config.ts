import placeablesJson from '../../../shared/data/placeables.json';
import type { RubbleBoxState } from '../protocol';

export interface C4ClientConfig {
  id: string;
  displayName: string;
  maxPerPlayer: number;
  maxPerTeam: number;
  cooldownSeconds: number;
  stickRange: number;
  minDistance: number;
  health: number;
  explosionRadius: number;
  explosionDamage: number;
  detonateCooldownSeconds: number;
}

export interface MineClientConfig {
  id: string;
  displayName: string;
  maxPerPlayer: number;
  maxPerTeam: number;
  cooldownSeconds: number;
  placeDistance: number;
  health: number;
  triggerRadius: number;
  explosionRadius: number;
  vehicleDamage: number;
}

export interface FortificationClientDef {
  kind: string;
  displayName: string;
  prefab: string;
  health: number;
  material: string;
  width: number;
  depth: number;
  height: number;
  maxPerPlayer: number;
  maxPerTeam: number;
  placeDistance: number;
  minPlaceDistance: number;
  cooldownSeconds: number;
  repairable: boolean;
  repairRate: number;
  repairRange: number;
}

export interface PlaceablesClientConfig {
  classes: {
    c4: string[];
    mine: string[];
    fortification: string[];
    repair: string[];
  };
  keyframeIntervalTicks: number;
  c4: C4ClientConfig;
  mine: MineClientConfig;
  repair: { startCooldownSeconds: number; progressIntervalTicks: number };
  rubble: { heightFraction: number; minHeight: number; maxHeight: number };
  fortifications: FortificationClientDef[];
}

type RawPlaceables = Partial<{
  classes: Partial<PlaceablesClientConfig['classes']>;
  keyframeIntervalTicks: number;
  c4: Partial<C4ClientConfig> & { maxPerPlayer?: number };
  mine: Partial<MineClientConfig>;
  repair: Partial<PlaceablesClientConfig['repair']>;
  rubble: Partial<PlaceablesClientConfig['rubble']>;
  fortifications: Array<Partial<FortificationClientDef>>;
}>;

/** Client mirror of shared/data/placeables.json (same source as the server). */
export function loadPlaceablesClientConfig(): PlaceablesClientConfig {
  const raw = placeablesJson as RawPlaceables;
  return normalizePlaceablesClientConfig(raw);
}

export function normalizePlaceablesClientConfig(raw: RawPlaceables): PlaceablesClientConfig {
  const classes = raw.classes ?? {};
  const c4 = raw.c4 ?? {};
  const mine = raw.mine ?? {};
  const repair = raw.repair ?? {};
  const rubble = raw.rubble ?? {};
  return {
    classes: {
      c4: classes.c4 ?? ['engineer'],
      mine: classes.mine ?? ['engineer'],
      fortification: classes.fortification ?? ['support'],
      repair: classes.repair ?? ['engineer', 'support'],
    },
    keyframeIntervalTicks: raw.keyframeIntervalTicks ?? 300,
    c4: {
      id: c4.id ?? 'c4',
      displayName: c4.displayName ?? 'C4 炸药',
      maxPerPlayer: c4.maxPerPlayer ?? 6,
      maxPerTeam: c4.maxPerTeam ?? 24,
      cooldownSeconds: c4.cooldownSeconds ?? 0.5,
      stickRange: c4.stickRange ?? 3.5,
      minDistance: c4.minDistance ?? 0.25,
      health: c4.health ?? 20,
      explosionRadius: c4.explosionRadius ?? 9,
      explosionDamage: c4.explosionDamage ?? 300,
      detonateCooldownSeconds: c4.detonateCooldownSeconds ?? 0.5,
    },
    mine: {
      id: mine.id ?? 'landmine',
      displayName: mine.displayName ?? '反载具雷',
      maxPerPlayer: mine.maxPerPlayer ?? 4,
      maxPerTeam: mine.maxPerTeam ?? 16,
      cooldownSeconds: mine.cooldownSeconds ?? 1,
      placeDistance: mine.placeDistance ?? 1.8,
      health: mine.health ?? 60,
      triggerRadius: mine.triggerRadius ?? 3,
      explosionRadius: mine.explosionRadius ?? 7,
      vehicleDamage: mine.vehicleDamage ?? 800,
    },
    repair: {
      startCooldownSeconds: repair.startCooldownSeconds ?? 0.25,
      progressIntervalTicks: repair.progressIntervalTicks ?? 6,
    },
    rubble: {
      heightFraction: rubble.heightFraction ?? 0.35,
      minHeight: rubble.minHeight ?? 0.35,
      maxHeight: rubble.maxHeight ?? 1.2,
    },
    fortifications:
      raw.fortifications && raw.fortifications.length > 0
        ? raw.fortifications.map((f) => ({
            kind: f.kind ?? '',
            displayName: f.displayName ?? f.kind ?? '',
            prefab: f.prefab ?? f.kind ?? '',
            health: f.health ?? 350,
            material: f.material ?? 'concrete',
            width: f.width ?? 2,
            depth: f.depth ?? 1,
            height: f.height ?? 1,
            maxPerPlayer: f.maxPerPlayer ?? 4,
            maxPerTeam: f.maxPerTeam ?? 12,
            placeDistance: f.placeDistance ?? 2.8,
            minPlaceDistance: f.minPlaceDistance ?? 1.2,
            cooldownSeconds: f.cooldownSeconds ?? 2,
            repairable: f.repairable ?? true,
            repairRate: f.repairRate ?? 50,
            repairRange: f.repairRange ?? 4,
          }))
        : [
            {
              kind: 'large_hesco_wall',
              displayName: '大型 Hesco 墙',
              prefab: 'hesco',
              health: 600,
              material: 'concrete',
              width: 3,
              depth: 1,
              height: 2.2,
              maxPerPlayer: 4,
              maxPerTeam: 12,
              placeDistance: 3.2,
              minPlaceDistance: 1.5,
              cooldownSeconds: 3,
              repairable: true,
              repairRate: 60,
              repairRange: 4,
            },
            {
              kind: 'sandbag',
              displayName: '沙袋工事',
              prefab: 'sandbag',
              health: 350,
              material: 'concrete',
              width: 2.4,
              depth: 0.9,
              height: 1.1,
              maxPerPlayer: 4,
              maxPerTeam: 16,
              placeDistance: 2.8,
              minPlaceDistance: 1.2,
              cooldownSeconds: 2,
              repairable: true,
              repairRate: 50,
              repairRange: 4,
            },
          ],
  };
}

export function classAllowedForPlaceable(classId: string | undefined, list: readonly string[]): boolean {
  if (!classId) return false;
  const normalized = classId.trim().toLowerCase();
  return list.some((item) => item.trim().toLowerCase() === normalized);
}

export function fortificationFor(config: PlaceablesClientConfig, kind: string): FortificationClientDef | undefined {
  return config.fortifications.find((f) => f.kind === kind);
}

export function placeableKindLabel(config: PlaceablesClientConfig, kind: string): string {
  if (kind === config.c4.id) return config.c4.displayName;
  if (kind === config.mine.id) return config.mine.displayName;
  return fortificationFor(config, kind)?.displayName ?? kind;
}

export function placeableDenyReasonLabel(reason: string): string {
  switch (reason) {
    case 'invalid_action':
      return '无效操作';
    case 'invalid_kind':
      return '无效放置物类型';
    case 'dead':
      return '阵亡状态';
    case 'riding':
      return '载具内不可操作';
    case 'cooldown':
      return '冷却中';
    case 'class_not_allowed':
      return '当前兵种无权限';
    case 'limit_reached':
      return '已达个人数量上限';
    case 'team_limit_reached':
      return '已达团队数量上限';
    case 'no_surface':
      return '未命中可粘附表面';
    case 'too_close':
      return '距离过近';
    case 'too_far':
      return '距离过远';
    case 'invalid_surface':
      return '表面不可粘附';
    case 'out_of_bounds':
      return '超出地图边界';
    case 'uneven_ground':
      return '地面不平';
    case 'obstructed':
      return '位置被阻挡';
    case 'overlap':
      return '与已有放置物重叠';
    case 'invalid_target':
      return '目标无效';
    case 'not_owner':
      return '仅拥有者可引爆';
    case 'no_target':
      return '没有可用目标';
    case 'not_repairable':
      return '该工事不可修复';
    case 'full_health':
      return '工事耐久已满';
    case 'not_repairing':
      return '当前未在修复';
    default:
      return reason || '未知原因';
  }
}

export function rotatedHalfExtents(width: number, depth: number, yaw: number): {
  hx: number;
  hz: number;
} {
  const c = Math.abs(Math.cos(yaw));
  const s = Math.abs(Math.sin(yaw));
  return {
    hx: (c * width + s * depth) / 2,
    hz: (s * width + c * depth) / 2,
  };
}

/** Same rubble box formula as server/internal/room.placeableRubbleFor. */
export function derivePlaceableRubbleBox(
  id: number,
  def: Pick<FortificationClientDef, 'width' | 'depth' | 'height'>,
  pos: { x: number; y: number; z: number },
  yaw: number,
  rubble: Pick<PlaceablesClientConfig['rubble'], 'heightFraction' | 'minHeight' | 'maxHeight'>,
): RubbleBoxState {
  const { hx, hz } = rotatedHalfExtents(def.width, def.depth, yaw);
  let height = def.height * rubble.heightFraction;
  if (height < rubble.minHeight) height = rubble.minHeight;
  if (height > rubble.maxHeight) height = rubble.maxHeight;
  if (height > def.height) height = def.height;
  const clean = (v: number) => (v === 0 ? 0 : v);
  return {
    id: `rubble/placeable/${id}`,
    instanceId: `placeable/${id}`,
    minX: clean(pos.x - hx),
    minY: clean(pos.y),
    minZ: clean(pos.z - hz),
    maxX: clean(pos.x + hx),
    maxY: clean(pos.y + height),
    maxZ: clean(pos.z + hz),
  };
}
