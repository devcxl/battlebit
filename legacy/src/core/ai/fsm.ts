/**
 * 有限状态机基座（技术方案 §7.1）。
 * 最小实现：状态注册 + 转移守卫 + enter/update/exit。
 */

export interface FSMState<CTX> {
  enter?(ctx: CTX): void;
  update(ctx: CTX, dt: number): void;
  exit?(ctx: CTX): void;
  canExitTo: string[];
}

export class FSM<CTX extends Record<string, any>> {
  private states = new Map<string, FSMState<CTX>>();
  current: string;

  constructor(current: string) {
    this.current = current;
  }

  register(name: string, state: FSMState<CTX>): void {
    this.states.set(name, state);
  }

  get currentState(): FSMState<CTX> | undefined {
    return this.states.get(this.current);
  }

  transition(name: string, ctx: CTX): boolean {
    const from = this.states.get(this.current);
    if (from && !from.canExitTo.includes(name)) return false;
    if (!this.states.has(name)) return false;
    from?.exit?.(ctx);
    this.current = name;
    this.states.get(name)?.enter?.(ctx);
    return true;
  }

  update(ctx: CTX, dt: number): void {
    this.currentState?.update(ctx, dt);
  }
}
