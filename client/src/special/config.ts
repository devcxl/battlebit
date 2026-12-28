import specialJson from '../../../shared/data/special-equipment.json';

export interface RiotShieldClientConfig {
  id: string;
  displayName: string;
  gadgetId: string;
  numericId: number;
  frontDamageReduction: number;
  frontHalfAngleDeg: number;
  moveSpeedMultiplier: number;
  sprintAllowed: boolean;
  weaponsDisabled: boolean;
  switchCooldownSeconds: number;
}

export interface ToolClientConfig {
  id: string;
  displayName: string;
  gadgetId: string;
  numericId: number;
  swingCooldownSeconds: number;
  range: number;
  playerDamage: number;
  partDamage: number;
  fortDamage: number;
  playerHalfAngleDeg: number;
  allowedPartTypes: string[];
  partTypeMultipliers: Record<string, number>;
  audioSlot: string;
  notes?: string;
}

export interface GrappleClientConfig {
  id: string;
  displayName: string;
  gadgetId: string;
  numericId: number;
  maxDistance: number;
  minDistance: number;
  pullSpeed: number;
  stopDistance: number;
  maxPullSeconds: number;
  cooldownSeconds: number;
  maxUses: number;
  allowedSurfaces: string[];
  audioSlot: string;
}

export interface AmmoKitClientConfig {
  id: string;
  displayName: string;
  gadgetId: string;
  numericId: number;
  maxActivePerPlayer: number;
  maxDeployments: number;
  cooldownSeconds: number;
  durationSeconds: number;
  radius: number;
  pulseIntervalSeconds: number;
  maxCharges: number;
  placeDistance: number;
  ammoFraction: number;
  throwablesAmount: number;
  explosivesAmount: number;
  bandagesAmount: number;
  clearOnOwnerDeath: boolean;
  audioSlot: string;
}

export interface SpecialClientConfig {
  classes: {
    riot_shield: string[];
    sledge_hammer: string[];
    pickaxe: string[];
    grappling_hook: string[];
    small_ammo_kit: string[];
    heavy_ammo_kit: string[];
  };
  defaultGrenades: number;
  defaultExplosives: number;
  riotShield: RiotShieldClientConfig;
  tools: Record<string, ToolClientConfig>;
  toolOrder: string[];
  grapplingHook: GrappleClientConfig;
  ammoKits: AmmoKitClientConfig[];
  largeHescoWall: { fortificationKind: string; requiredClass: string };
}

type Raw = Omit<
  Partial<SpecialClientConfig>,
  'riotShield' | 'grapplingHook' | 'tools' | 'ammoKits' | 'support'
> & {
  tools?: Record<string, Partial<ToolClientConfig>>;
  ammoKits?: Array<Partial<AmmoKitClientConfig>>;
  support?: { largeHescoWall?: Partial<SpecialClientConfig['largeHescoWall']> };
  riotShield?: Partial<RiotShieldClientConfig>;
  grapplingHook?: Partial<GrappleClientConfig>;
};

const raw = specialJson as unknown as Raw;

export function loadSpecialClientConfig(): SpecialClientConfig {
  return normalizeSpecialClientConfig(raw);
}

export function normalizeSpecialClientConfig(input: Raw): SpecialClientConfig {
  const classes = input.classes ?? ({} as SpecialClientConfig['classes']);
  const rs = input.riotShield ?? {};
  const gh = input.grapplingHook ?? {};
  const tools: Record<string, ToolClientConfig> = {};
  for (const [id, t] of Object.entries(input.tools ?? {})) {
    tools[id] = {
      id: t.id ?? id,
      displayName: t.displayName ?? id,
      gadgetId: t.gadgetId ?? id,
      numericId: t.numericId ?? 0,
      swingCooldownSeconds: t.swingCooldownSeconds ?? 0.9,
      range: t.range ?? 2.5,
      playerDamage: t.playerDamage ?? 15,
      partDamage: t.partDamage ?? 60,
      fortDamage: t.fortDamage ?? 50,
      playerHalfAngleDeg: t.playerHalfAngleDeg ?? 35,
      allowedPartTypes: t.allowedPartTypes ?? [],
      partTypeMultipliers: t.partTypeMultipliers ?? { default: 1 },
      audioSlot: t.audioSlot ?? 'part_damaged',
      notes: t.notes,
    };
  }
  const kits = (input.ammoKits ?? []).map((k) => ({
    id: k.id ?? 'ammo_kit',
    displayName: k.displayName ?? k.id ?? '弹药包',
    gadgetId: k.gadgetId ?? k.id ?? 'ammo_kit',
    numericId: k.numericId ?? 0,
    maxActivePerPlayer: k.maxActivePerPlayer ?? 1,
    maxDeployments: k.maxDeployments ?? 2,
    cooldownSeconds: k.cooldownSeconds ?? 8,
    durationSeconds: k.durationSeconds ?? 12,
    radius: k.radius ?? 4,
    pulseIntervalSeconds: k.pulseIntervalSeconds ?? 1,
    maxCharges: k.maxCharges ?? 4,
    placeDistance: k.placeDistance ?? 1.2,
    ammoFraction: k.ammoFraction ?? 0.5,
    throwablesAmount: k.throwablesAmount ?? 0,
    explosivesAmount: k.explosivesAmount ?? 0,
    bandagesAmount: k.bandagesAmount ?? 0,
    clearOnOwnerDeath: k.clearOnOwnerDeath ?? true,
    audioSlot: k.audioSlot ?? 'ammo_kit_place',
  }));
  return {
    classes: {
      riot_shield: classes.riot_shield ?? ['assault'],
      sledge_hammer: classes.sledge_hammer ?? ['assault'],
      pickaxe: classes.pickaxe ?? ['assault'],
      grappling_hook: classes.grappling_hook ?? ['assault', 'recon'],
      small_ammo_kit: classes.small_ammo_kit ?? ['assault'],
      heavy_ammo_kit: classes.heavy_ammo_kit ?? ['support'],
    },
    defaultGrenades: input.defaultGrenades ?? 2,
    defaultExplosives: input.defaultExplosives ?? 1,
    riotShield: {
      id: rs.id ?? 'riot_shield',
      displayName: rs.displayName ?? '防暴盾',
      gadgetId: rs.gadgetId ?? 'riot_shield',
      numericId: rs.numericId ?? 210,
      frontDamageReduction: rs.frontDamageReduction ?? 0.65,
      frontHalfAngleDeg: rs.frontHalfAngleDeg ?? 60,
      moveSpeedMultiplier: rs.moveSpeedMultiplier ?? 0.65,
      sprintAllowed: rs.sprintAllowed ?? false,
      weaponsDisabled: rs.weaponsDisabled ?? true,
      switchCooldownSeconds: rs.switchCooldownSeconds ?? 0.75,
    },
    tools,
    toolOrder: Object.keys(tools).sort(),
    grapplingHook: {
      id: gh.id ?? 'grappling_hook',
      displayName: gh.displayName ?? '抓钩',
      gadgetId: gh.gadgetId ?? 'grappling_hook',
      numericId: gh.numericId ?? 230,
      maxDistance: gh.maxDistance ?? 28,
      minDistance: gh.minDistance ?? 1.5,
      pullSpeed: gh.pullSpeed ?? 12,
      stopDistance: gh.stopDistance ?? 1.6,
      maxPullSeconds: gh.maxPullSeconds ?? 3.5,
      cooldownSeconds: gh.cooldownSeconds ?? 2,
      maxUses: gh.maxUses ?? 3,
      allowedSurfaces: gh.allowedSurfaces ?? ['box', 'terrain'],
      audioSlot: gh.audioSlot ?? 'grapple_fire',
    },
    ammoKits: kits,
    largeHescoWall: {
      fortificationKind: input.support?.largeHescoWall?.fortificationKind ?? 'large_hesco_wall',
      requiredClass: input.support?.largeHescoWall?.requiredClass ?? 'support',
    },
  };
}

export function specialClassAllowed(classId: string, list: string[]): boolean {
  return list.some((id) => id.toLowerCase() === classId.toLowerCase());
}

export function ammoKitFor(config: SpecialClientConfig, gadgetOrId: string): AmmoKitClientConfig | undefined {
  return config.ammoKits.find((k) => k.id === gadgetOrId || k.gadgetId === gadgetOrId);
}

export function specialReasonLabel(reason: string): string {
  switch (reason) {
    case 'invalid_action':
      return '非法操作';
    case 'invalid_equipment':
      return '当前配装无法使用该装备';
    case 'cooldown':
      return '冷却中';
    case 'busy':
      return '正在使用其他装备';
    case 'no_uses':
      return '使用次数已耗尽';
    case 'limit_reached':
      return '已达数量上限';
    case 'no_target':
      return '未找到可用目标';
    case 'too_close':
      return '距离过近';
    case 'invalid_surface':
      return '表面不可用';
    case 'not_active':
      return '未在使用中';
    case 'shield_active':
      return '持盾时无法使用';
    case 'dead':
      return '已倒地/阵亡';
    case 'riding':
      return '乘载具时无法使用';
    case 'invalid_kind':
      return '未知装备';
    case 'out_of_bounds':
      return '超出地图边界';
    case 'uneven_ground':
      return '地面不平';
    default:
      return reason || '未知错误';
  }
}

export function shieldBlockPercent(config: SpecialClientConfig): number {
  return Math.round(config.riotShield.frontDamageReduction * 100);
}
