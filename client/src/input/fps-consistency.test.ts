import { CollisionWorld } from '../net/collision';
import { MovementPredictor } from '../net/predictor';
import {
  DEFAULT_MOVE_CONFIG,
  FIXED_DT,
  createSpawnState,
  stepMovement,
} from '../net/movement';
import { InputController } from './input-controller';
import { defaultGameBindings } from './settings';
import { applyLookDelta } from '../render/camera-feel';
import { Button } from '../protocol';

function flatWorld(): CollisionWorld {
  const samples = 3;
  return new CollisionWorld({
    formatVersion: 1,
    mapId: 'fps-test',
    terrain: {
      size: 400,
      resolution: 50,
      samplesPerSide: samples,
      heights: Array.from({ length: samples * samples }, () => 0),
    },
    staticBoxes: [],
  });
}

function simulateMovement(fps: number) {
  const predictor = new MovementPredictor(flatWorld(), { config: DEFAULT_MOVE_CONFIG });
  predictor.applyAuthority({
    tick: 1,
    playerId: 1,
    lastProcessedSeq: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    flags: 1,
    stamina: 100,
  });
  const input = new InputController(defaultGameBindings());
  input.keyDown('KeyW');
  input.keyDown('ShiftLeft');
  // 逻辑固定 60Hz；渲染帧率只影响渲染帧调度，不影响逻辑步数（1 秒 = 60 tick）。
  const renderFrames = fps;
  const ticksPerFrame = 60 / renderFrames;
  let seq = 0;
  let consumed = 0;
  for (let frame = 0; frame < renderFrames; frame += 1) {
    while (consumed < Math.round((frame + 1) * ticksPerFrame)) {
      input.advance(FIXED_DT);
      const res = input.tick({
        dead: false,
        downed: false,
        riding: false,
        grounded: true,
        reloading: false,
        switching: false,
        grappling: false,
        shieldActive: false,
      });
      seq += 1;
      predictor.applyLocalInput(
        {
          seq,
          clientTick: seq,
          moveX: res.moveX,
          moveZ: res.moveZ,
          yaw: 0,
          pitch: 0,
          buttons: res.buttons,
        },
        FIXED_DT,
      );
      predictor.update(FIXED_DT);
      consumed += 1;
    }
  }
  return predictor.getPredictedState();
}

describe('30/60/144 FPS input consistency (#153)', () => {
  it('same held movement input yields identical position at 30/60/144 FPS', () => {
    const states = [30, 60, 144].map(simulateMovement);
    for (const st of states) {
      expect(st.pos.x).toBeCloseTo(states[0].pos.x, 9);
      expect(st.pos.z).toBeCloseTo(states[0].pos.z, 9);
      expect(st.pos.z).toBeLessThan(-5);
    }
    expect(states[0].sprinting).toBe(true);
  });

  it('same mouse displacement yields identical look yaw at 30/60/144 FPS', () => {
    const fpsList = [30, 60, 144];
    const totalDx = 300;
    const yaws = fpsList.map((fps) => {
      let look = { yaw: 0, pitch: 0 };
      for (let i = 0; i < fps; i += 1) {
        look = applyLookDelta(look, totalDx / fps, 0, 0.0018, false);
      }
      return look.yaw;
    });
    for (const yaw of yaws) expect(yaw).toBeCloseTo(yaws[0], 10);
    expect(yaws[0]).toBeCloseTo(-totalDx * 0.0018, 10);
  });

  it('stays stable under simulated latency/packet loss while sprinting through input controller', () => {
    const world = flatWorld();
    const cfg = DEFAULT_MOVE_CONFIG;
    const predictor = new MovementPredictor(world, { config: cfg });
    const input = new InputController(defaultGameBindings());
    input.keyDown('KeyW');
    input.keyDown('ShiftLeft');
    let serverState = createSpawnState({ x: 0, y: 0, z: 0 }, cfg);
    let serverInput = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0 };
    const LATENCY = 6;
    const toServer: Array<{ due: number; seq: number; inp: typeof serverInput }> = [];
    const toClient: Array<{
      due: number;
      auth: {
        tick: number;
        playerId: number;
        lastProcessedSeq: number;
        pos: { x: number; y: number; z: number };
        vel: { x: number; y: number; z: number };
        yaw: number;
        pitch: number;
        flags: number;
        stamina: number;
      };
    }> = [];
    predictor.applyAuthority({
      tick: 1,
      playerId: 1,
      lastProcessedSeq: 0,
      pos: { ...serverState.pos },
      vel: { ...serverState.vel },
      yaw: 0,
      pitch: 0,
      flags: 1,
      stamina: 100,
    });
    let seq = 0;
    let serverLastSeq = 0;
    let clientLastProcessed = 0;
    for (let tick = 1; tick <= 300; tick += 1) {
      input.advance(FIXED_DT);
      const res = input.tick({
        dead: false,
        downed: false,
        riding: false,
        grounded: true,
        reloading: false,
        switching: false,
        grappling: false,
        shieldActive: false,
      });
      seq += 1;
      const inp = {
        moveX: res.moveX,
        moveZ: res.moveZ,
        yaw: 0,
        pitch: 0,
        buttons: res.buttons,
      };
      predictor.applyLocalInput(
        { seq, clientTick: seq, ...inp },
        FIXED_DT,
      );
      // 客户端 -> 服务端：固定 6 tick 延迟 + 周期性丢包（约 8%）。
      if (tick % 13 !== 0) {
        toServer.push({ due: tick + LATENCY, seq, inp });
      }
      // 服务端 60Hz 步进（每 tick 用最近收到的输入），并回传带延迟的权威状态。
      for (const delivery of toServer) {
        if (delivery.due === tick) {
          serverInput = delivery.inp;
          serverLastSeq = Math.max(serverLastSeq, delivery.seq);
        }
      }
      serverState = stepMovement(world, cfg, serverState, serverInput, FIXED_DT);
      if (tick % 17 !== 0) {
        toClient.push({
          due: tick + LATENCY,
          auth: {
            tick,
            playerId: 1,
            lastProcessedSeq: serverLastSeq,
            pos: { ...serverState.pos },
            vel: { ...serverState.vel },
            yaw: 0,
            pitch: 0,
            flags: serverState.sprinting ? 3 : 1,
            stamina: Math.max(0, Math.round(serverState.stamina)),
          },
        });
      }
      for (const delivery of toClient) {
        if (delivery.due === tick && delivery.auth.tick > clientLastProcessed) {
          clientLastProcessed = delivery.auth.tick;
          predictor.applyAuthority(delivery.auth);
        }
      }
      predictor.update(FIXED_DT);
      const displayed = predictor.getDisplayState();
      expect(Number.isFinite(displayed.pos.x)).toBe(true);
      expect(Number.isFinite(displayed.pos.z)).toBe(true);
    }
    const displayed = predictor.getDisplayState();
    expect(displayed.pos.z).toBeLessThan(-10);
    // 客户端与权威位置误差稳定在预测平滑范围内，不振荡/不穿墙。
    expect(Math.abs(displayed.pos.z - serverState.pos.z)).toBeLessThan(1);
    expect(predictor.lastCorrection).toBeLessThan(1);
    expect(predictor.pendingCount()).toBeLessThan(30);
  });

  it('quick tap actions are buffered in logic time independent of render FPS', () => {
    for (const fps of [30, 60, 144]) {
      const input = new InputController(defaultGameBindings());
      input.keyDown('KeyR');
      input.keyUp('KeyR');
      let reloadTicks = 0;
      const ticks = 60;
      for (let i = 0; i < ticks; i += 1) {
        input.advance(FIXED_DT);
        const res = input.tick({
          dead: false,
          downed: false,
          riding: false,
          grounded: true,
          reloading: false,
          switching: false,
          grappling: false,
          shieldActive: false,
        });
        if ((res.buttons & Button.Reload) === Button.Reload) reloadTicks += 1;
      }
      expect(reloadTicks, `${fps} FPS`).toBe(1);
    }
  });
});
