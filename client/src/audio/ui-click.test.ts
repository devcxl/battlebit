import { installUiClickSound, isUiClickSoundTarget } from './ui-click';

describe('global UI click sound hook (#184)', () => {
  it('matches enabled buttons/role=button anchors and excludes disabled/pointer-lock/drag/hijacked targets', () => {
    document.body.innerHTML = `
      <button id="ok">OK</button>
      <button id="disabled" disabled>Disabled</button>
      <button id="aria-disabled" aria-disabled="true">Aria disabled</button>
      <div id="role" role="button">Role</div>
      <span id="silent" data-ui-sound="off"><button id="silent-btn">Silent</button></span>
      <div id="plain">Plain</div>
      <a id="link" href="#">Link</a>
      <a id="btn-link" class="btn" href="#">Btn link</a>
    `;
    const el = (id: string) => document.getElementById(id);
    expect(isUiClickSoundTarget({ target: el('ok'), pointerLocked: false, dragged: false })).toBe(true);
    expect(isUiClickSoundTarget({ target: el('role'), pointerLocked: false, dragged: false })).toBe(true);
    expect(isUiClickSoundTarget({ target: el('btn-link'), pointerLocked: false, dragged: false })).toBe(true);
    expect(isUiClickSoundTarget({ target: el('disabled'), pointerLocked: false, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('aria-disabled'), pointerLocked: false, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('plain'), pointerLocked: false, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('link'), pointerLocked: false, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('silent-btn'), pointerLocked: false, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('ok'), pointerLocked: true, dragged: false })).toBe(false);
    expect(isUiClickSoundTarget({ target: el('ok'), pointerLocked: false, dragged: true })).toBe(false);
    expect(
      isUiClickSoundTarget({ target: el('ok'), pointerLocked: false, dragged: false, defaultPrevented: true }),
    ).toBe(false);
  });

  it('installs a non-hijacking bubbling click listener and suppresses drags', () => {
    document.body.innerHTML = '<button id="ok">OK</button><button id="off" disabled>Off</button>';
    const button = document.getElementById('ok')!;
    const disabled = document.getElementById('off')!;
    let plays = 0;
    const uninstall = installUiClickSound({ onUiClick: () => (plays += 1) });
    try {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      button.dispatchEvent(click);
      expect(plays).toBe(1);
      expect(click.defaultPrevented).toBe(false);

      disabled.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(plays).toBe(1);

      // Drag press/move/up suppresses the follow-up click.
      button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      button.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 40, clientY: 10 }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(plays).toBe(1);

      // A normal press/click still plays.
      button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      button.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 12, clientY: 10 }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(plays).toBe(2);
    } finally {
      uninstall();
    }
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(plays).toBe(2);
  });
});
