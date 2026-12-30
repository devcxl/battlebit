import { Button } from '../protocol';
import { ACTION_BUFFER_SECONDS, InputController, type InputContext } from './input-controller';
import { defaultGameBindings } from './settings';
import { applyLookDelta } from '../render/camera-feel';
import { FIXED_DT } from '../net/movement';

function context(overrides: Partial<InputContext> = {}): InputContext {
  return {
    dead: false,
    downed: false,
    riding: false,
    grounded: true,
    reloading: false,
    switching: false,
    grappling: false,
    shieldActive: false,
    ...overrides,
  };
}

function controller() {
  return new InputController(defaultGameBindings());
}

describe('InputController edge queue and action buffering', () => {
  it('captures a quick tap whose keydown+keyup arrive between two logic ticks', () => {
    const input = controller();
    input.keyDown('KeyR');
    input.keyUp('KeyR');
    input.advance(FIXED_DT);
    const tick = input.tick(context());
    expect(tick.buttons & Button.Reload).toBe(Button.Reload);
    // 只消费一次：下一 tick 按钮归零，避免粘键/重复换弹。
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(0);
  });

  it('ignores keyboard auto-repeat so held R does not re-trigger', () => {
    const input = controller();
    input.keyDown('KeyR', false);
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(Button.Reload);
    input.keyDown('KeyR', true);
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(0);
  });

  it('buffers rapid switch/slot presses across a frame drop', () => {
    const input = controller();
    input.keyDown('KeyQ');
    input.keyUp('KeyQ');
    input.keyDown('Digit1');
    input.keyUp('Digit1');
    input.advance(FIXED_DT);
    const tick = input.tick(context());
    expect(tick.buttons & Button.SwitchWeapon).toBe(Button.SwitchWeapon);
    // 同一 tick 里先切枪则 Digit1 缓冲会等待 switching 结束；此处不切枪
    expect(tick.buttons & Button.WeaponSlot1).toBe(Button.WeaponSlot1);
  });

  it('keeps a buffered reload until switching/reloading ends, then expires after window', () => {
    const input = controller();
    input.keyDown('KeyR');
    input.keyUp('KeyR');
    input.advance(FIXED_DT);
    expect(input.tick(context({ switching: true })).buttons & Button.Reload).toBe(0);
    // 仍在 0.15s 窗口内，切枪结束后合法即触发一次。
    for (let i = 0; i < 4; i += 1) {
      input.advance(FIXED_DT);
      const res = input.tick(context({ switching: i < 3 }));
      if (i === 3) expect(res.buttons & Button.Reload).toBe(Button.Reload);
    }
    input.keyDown('KeyR');
    input.keyUp('KeyR');
    const waitTicks = Math.ceil((ACTION_BUFFER_SECONDS + 0.05) / FIXED_DT);
    for (let i = 0; i < waitTicks; i += 1) {
      input.advance(FIXED_DT);
      expect(input.tick(context({ switching: true })).buttons & Button.Reload).toBe(0);
    }
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(0);
  });

  it('buffers jump while airborne and triggers on landing within 0.15s', () => {
    const input = controller();
    input.keyDown('Space');
    input.keyUp('Space');
    input.advance(FIXED_DT);
    expect(input.tick(context({ grounded: false })).buttons & Button.Jump).toBe(0);
    input.advance(FIXED_DT);
    const landed = input.tick(context({ grounded: true }));
    expect(landed.buttons & Button.Jump).toBe(Button.Jump);
  });

  it('supports quick tap fire/ADS and holds continuous movement', () => {
    const input = controller();
    input.mouseDown(0);
    input.mouseUp(0);
    input.mouseDown(2);
    input.mouseUp(2);
    input.advance(FIXED_DT);
    const tap = input.tick(context());
    expect(tap.buttons & Button.Fire).toBe(Button.Fire);
    expect(tap.buttons & Button.ADS).toBe(Button.ADS);
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & (Button.Fire | Button.ADS)).toBe(0);

    input.keyDown('KeyW');
    input.keyDown('ShiftLeft');
    input.advance(FIXED_DT);
    const held = input.tick(context());
    expect(held.moveZ).toBe(-1);
    expect(held.buttons & Button.Sprint).toBe(Button.Sprint);
    input.keyUp('KeyW');
    input.advance(FIXED_DT);
    expect(input.tick(context()).moveZ).toBe(0);
  });

  it('clears movement/combat input when downed or dead but keeps medical requests', () => {
    const input = controller();
    input.keyDown('KeyW');
    input.mouseDown(0);
    input.keyDown('KeyH');
    input.keyUp('KeyH');
    input.advance(FIXED_DT);
    const downed = input.tick(context({ downed: true }));
    expect(downed.moveZ).toBe(0);
    expect(downed.buttons).toBe(0);
    expect(downed.actions).toContain('bandage');

    input.keyDown('KeyG');
    input.keyUp('KeyG');
    input.advance(FIXED_DT);
    const dead = input.tick(context({ dead: true }));
    expect(dead.moveZ).toBe(0);
    expect(dead.buttons).toBe(0);
    expect(dead.actions).toEqual([]);
  });

  it('supports rebinding: the old key stops working and the new key triggers the action', () => {
    const bindings = { ...defaultGameBindings(), reload: 'KeyT' };
    const input = new InputController(bindings);
    input.keyDown('KeyR');
    input.keyUp('KeyR');
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(0);
    input.keyDown('KeyT');
    input.keyUp('KeyT');
    input.advance(FIXED_DT);
    expect(input.tick(context()).buttons & Button.Reload).toBe(Button.Reload);
  });

  it('triggers rebindable vehicle horn only while riding', () => {
    const input = controller();
    input.keyDown('KeyJ');
    input.keyUp('KeyJ');
    input.advance(FIXED_DT);
    expect(input.tick(context()).actions).not.toContain('vehicleHorn');
    // Burst expires without triggering outside a vehicle.
    input.advance(0.2);
    expect(input.tick(context({ riding: true })).actions).not.toContain('vehicleHorn');

    input.keyDown('KeyJ');
    input.keyUp('KeyJ');
    input.advance(FIXED_DT);
    expect(input.tick(context({ riding: true })).actions).toContain('vehicleHorn');
  });

  it('uses buffered discrete actions for interact/gadget/medical/beacon in fixed priority order', () => {
    const input = controller();
    input.keyDown('KeyE');
    input.keyUp('KeyE');
    input.keyDown('KeyN');
    input.keyUp('KeyN');
    input.advance(FIXED_DT);
    const tick = input.tick(context());
    expect(tick.actions).toEqual(['interact', 'beacon']);
  });
});

describe('frame-rate independent input and look', () => {
  it('same mouse delta produces identical yaw at 30/60/144 FPS because mouse delta is not scaled by dt', () => {
    const sensitivity = 0.0022;
    const totalDx = 144;
    const results = [30, 60, 144].map((fps) => {
      const frames = fps; // 1 second
      const perFrame = totalDx / frames;
      let look = { yaw: 0, pitch: 0 };
      for (let i = 0; i < frames; i += 1) {
        look = applyLookDelta(look, perFrame, 0, sensitivity, false);
      }
      return look.yaw;
    });
    expect(results[0]).toBeCloseTo(results[1], 10);
    expect(results[1]).toBeCloseTo(results[2], 10);
    expect(results[0]).toBeCloseTo(-totalDx * sensitivity, 10);
  });

  it('a quick reload tap during a slow 30 FPS render frame is still delivered once', () => {
    const input = controller();
    input.keyDown('KeyR');
    input.keyUp('KeyR');
    // 模拟 30fps 渲染帧之间逻辑 tick 尚未运行；边沿队列保存了这次点按。
    for (let i = 0; i < 9; i += 1) {
      input.advance(FIXED_DT);
      const res = input.tick(context());
      expect(res.buttons & Button.Reload).toBe(i === 0 ? Button.Reload : 0);
    }
  });
});

describe('sprint cancels immediately into firing/ADS (#223)', () => {
  it('drops the Sprint bit while fire or aim is held so shots are immediate', () => {
    const input = controller();
    input.keyDown('KeyW');
    input.keyDown('ShiftLeft');
    input.advance(FIXED_DT);
    const sprinting = input.tick(context());
    expect(sprinting.buttons & Button.Sprint).toBe(Button.Sprint);

    input.mouseDown(0);
    input.advance(FIXED_DT);
    const firing = input.tick(context());
    expect(firing.buttons & Button.Fire).toBe(Button.Fire);
    expect(firing.buttons & Button.Sprint).toBe(0);

    input.mouseUp(0);
    input.advance(FIXED_DT);
    const resumed = input.tick(context());
    expect(resumed.buttons & Button.Sprint).toBe(Button.Sprint);

    input.mouseDown(2);
    input.advance(FIXED_DT);
    const aiming = input.tick(context());
    expect(aiming.buttons & Button.ADS).toBe(Button.ADS);
    expect(aiming.buttons & Button.Sprint).toBe(0);
  });
});
