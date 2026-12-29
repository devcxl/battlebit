/**
 * Global, conservative UI click sound hook (#184).
 * Listens to bubbling click events without preventing default or stopping
 * propagation, so game/menu interaction semantics stay untouched.
 */

const DRAG_TOLERANCE_PX = 8;

export interface UiClickContext {
  /** Element that was clicked (resolved via closest from event.target). */
  target: Element | null;
  /** True when document has pointer lock (in-game aiming). */
  pointerLocked: boolean;
  /** True when a pointer press moved beyond the drag tolerance before click. */
  dragged: boolean;
  /** True when another handler already prevented the click default. */
  defaultPrevented?: boolean;
}

/** Pure predicate deciding whether a click maps to the global `ui_click` slot. */
export function isUiClickSoundTarget(ctx: UiClickContext): boolean {
  if (ctx.pointerLocked) return false;
  if (ctx.dragged) return false;
  if (ctx.defaultPrevented) return false;
  const el = ctx.target;
  if (!el) return false;
  const button = el.closest?.('button, [role="button"], a.btn');
  if (!button) return false;
  if ((button as HTMLButtonElement).disabled) return false;
  if (button.getAttribute('aria-disabled') === 'true') return false;
  if (button.closest('[data-ui-sound="off"]')) return false;
  return true;
}

export interface UiClickInstallOptions {
  /** Play hook; callers should skip while audio is still locked. */
  onUiClick: () => void;
  doc?: Document;
  win?: Window;
}

/** Install global click tracking; returns a cleanup function. */
export function installUiClickSound(options: UiClickInstallOptions): () => void {
  const win = options.win ?? (typeof window !== 'undefined' ? window : null);
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
  if (!win || !doc) return () => undefined;

  let down: { x: number; y: number } | null = null;
  let dragSuppressed = false;

  const onPointerDown = (event: Event) => {
    const e = event as MouseEvent;
    if (typeof e.button === 'number' && e.button !== 0) {
      down = null;
      return;
    }
    down = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    dragSuppressed = false;
  };
  const onPointerUp = (event: Event) => {
    if (!down) return;
    const e = event as MouseEvent;
    const moved = Math.hypot((e.clientX ?? 0) - down.x, (e.clientY ?? 0) - down.y);
    dragSuppressed = moved > DRAG_TOLERANCE_PX;
    down = null;
  };
  const onPointerCancel = () => {
    down = null;
    dragSuppressed = false;
  };
  const onClick = (event: Event) => {
    const e = event as MouseEvent;
    const dragged = dragSuppressed;
    dragSuppressed = false;
    const target = e.target instanceof Element ? e.target : null;
    const pointerLocked = Boolean(doc.pointerLockElement);
    if (
      !isUiClickSoundTarget({
        target,
        pointerLocked,
        dragged,
        defaultPrevented: Boolean(e.defaultPrevented),
      })
    ) {
      return;
    }
    try {
      options.onUiClick();
    } catch {
      // UI audio feedback must never break click handling.
    }
  };

  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('pointerup', onPointerUp, true);
  doc.addEventListener('pointercancel', onPointerCancel, true);
  doc.addEventListener('click', onClick);
  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('pointerup', onPointerUp, true);
    doc.removeEventListener('pointercancel', onPointerCancel, true);
    doc.removeEventListener('click', onClick);
  };
}
