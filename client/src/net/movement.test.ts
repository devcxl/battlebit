import { Button } from '../protocol';
import { CollisionWorld, type CollisionBox, type CollisionPackage } from './collision';
import {
  DEFAULT_MOVE_CONFIG,
  FIXED_DT,
  createSpawnState,
  stepMovement,
  type MoveConfig,
} from './movement';

function makeWorld(
  size: number,
  boxes: CollisionBox[] = [],
  resolution = 2,
): CollisionWorld {
  const samples = Math.round(size / resolution) + 1;
  const pkg: CollisionPackage = {
    formatVersion: 1,
    mapId: 'synthetic',
    terrain: {
      size,
      resolution,
      samplesPerSide: samples,
      heights: new Array<number>(samples * samples).fill(0),
    },
    playableSize: size,
    staticBoxes: boxes,
  };
  return new CollisionWorld(pkg);
}

function box(id: string, min: [number, number, number], max: [number, number, number]): CollisionBox {
  return { id, min, max, material: 'concrete' };
}

function runForward(
  world: CollisionWorld,
  cfg: MoveConfig,
  ticks: number,
  buttons = 0,
): ReturnType<typeof createSpawnState> {
  let st = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
  for (let i = 0; i < ticks; i++) {
    st = stepMovement(world, cfg, st, { moveX: 0, moveZ: -1, yaw: 0, pitch: 0, buttons }, FIXED_DT);
  }
  return st;
}

describe('client movement physics (mirrors Go room.StepMovement)', () => {
  it('walks and sprints at configured speeds with yaw=0 facing -Z', () => {
    const world = makeWorld(100);
    const cfg = DEFAULT_MOVE_CONFIG;
    const walk = runForward(world, cfg, 60);
    expect(walk.pos.z).toBeCloseTo(-cfg.walkSpeed, 1);
    expect(walk.pos.x).toBeCloseTo(0, 6);
    expect(walk.grounded).toBe(true);

    const sprint = runForward(world, cfg, 60, Button.Sprint);
    expect(sprint.pos.z).toBeCloseTo(-cfg.sprintSpeed, 1);
    expect(sprint.sprinting).toBe(true);
    expect(sprint.stamina).toBeLessThan(cfg.staminaMax);
    expect(Math.abs(sprint.pos.z)).toBeGreaterThan(Math.abs(walk.pos.z));
  });

  it('supports configurable movement parameters (no hardcoded speeds)', () => {
    const world = makeWorld(100);
    const custom: MoveConfig = { ...DEFAULT_MOVE_CONFIG, walkSpeed: 3, sprintSpeed: 9 };
    const walk = runForward(world, custom, 60);
    expect(walk.pos.z).toBeCloseTo(-3, 1);
    const sprint = runForward(world, custom, 60, Button.Sprint);
    expect(sprint.pos.z).toBeCloseTo(-9, 1);
  });

  it('jumps only from ground, peaks, and lands back', () => {
    const world = makeWorld(100);
    const cfg = DEFAULT_MOVE_CONFIG;
    let st = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    st = stepMovement(world, cfg, st, { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Jump }, FIXED_DT);
    expect(st.grounded).toBe(false);
    expect(st.pos.y).toBeGreaterThan(0);
    let peak = st.pos.y;
    for (let i = 0; i < 60; i++) {
      st = stepMovement(world, cfg, st, { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 }, FIXED_DT);
      peak = Math.max(peak, st.pos.y);
    }
    expect(peak).toBeGreaterThan(0.7);
    expect(st.grounded).toBe(true);
    expect(st.pos.y).toBeCloseTo(0, 6);
  });

  it('collides with walls and slides along them without tunneling', () => {
    const world = makeWorld(100, [box('wall', [10, 0, -20], [12, 4, 20])]);
    const cfg = DEFAULT_MOVE_CONFIG;
    let st = createSpawnState({ x: 8, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 120; i++) {
      st = stepMovement(world, cfg, st, { moveX: 1, moveZ: -1, yaw: 0, pitch: 0, buttons: 0 }, FIXED_DT);
    }
    expect(st.pos.x).toBeLessThanOrEqual(10);
    expect(st.pos.x).toBeGreaterThan(9);
    expect(st.pos.z).toBeLessThan(-0.5);
  });

  it('steps up obstacles <= 0.4m and blocks taller ones', () => {
    const cfg = DEFAULT_MOVE_CONFIG;
    const low = makeWorld(100, [box('step-0.4', [10, 0, -5], [12, 0.4, 5])]);
    let st = createSpawnState({ x: 5, y: 0, z: 0 }, cfg);
    let climbed = false;
    for (let i = 0; i < 120; i++) {
      st = stepMovement(low, cfg, st, { moveX: 1, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 }, FIXED_DT);
      if (st.pos.x > 10.5 && st.pos.x < 11.5 && Math.abs(st.pos.y - 0.4) < 1e-6) {
        climbed = true;
        break;
      }
    }
    expect(climbed).toBe(true);

    const high = makeWorld(100, [box('step-0.5', [10, 0, -5], [12, 0.5, 5])]);
    let blocked = createSpawnState({ x: 5, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 120; i++) {
      blocked = stepMovement(high, cfg, blocked, { moveX: 1, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 }, FIXED_DT);
    }
    expect(blocked.pos.x).toBeLessThanOrEqual(10);
    expect(blocked.pos.y).toBeLessThan(1e-9);
  });

  it('uses parameterized map bounds for 600m and 1024m maps', () => {
    const cfg = DEFAULT_MOVE_CONFIG;
    const w600 = makeWorld(600);
    let s600 = createSpawnState({ x: 295, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 120; i++) {
      s600 = stepMovement(w600, cfg, s600, { moveX: 1, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Sprint }, FIXED_DT);
    }
    expect(s600.pos.x).toBeCloseTo(300 - cfg.radius, 5);

    const w1024 = makeWorld(1024, [box('far', [500, 0, -5], [502, 3, 5])]);
    let s1024 = createSpawnState({ x: 490, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 120; i++) {
      s1024 = stepMovement(w1024, cfg, s1024, { moveX: 1, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Sprint }, FIXED_DT);
    }
    expect(s1024.pos.x).toBeLessThanOrEqual(500);

    const wOpen = makeWorld(1024);
    let sOpen = createSpawnState({ x: 500, y: 0, z: 0 }, cfg);
    for (let i = 0; i < 120; i++) {
      sOpen = stepMovement(wOpen, cfg, sOpen, { moveX: 1, moveZ: 0, yaw: 0, pitch: 0, buttons: Button.Sprint }, FIXED_DT);
    }
    expect(sOpen.pos.x).toBeCloseTo(512 - cfg.radius, 5);
  });
});
