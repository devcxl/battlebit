/**
 * React UI -> Three.js 渲染器的命令总线。
 * UI 只发出离散命令（切机位、开关调试层等），不直接触碰 Three.js 对象。
 */
export type CommandHandler<Payload = unknown> = (payload: Payload) => void;

export class CommandBus {
  private readonly handlers = new Map<string, Set<CommandHandler>>();

  /** 注册命令处理器，返回取消注册函数。 */
  register<Payload = unknown>(
    name: string,
    handler: CommandHandler<Payload>,
  ): () => void {
    const set = this.handlers.get(name);
    const wrapped = handler as CommandHandler;
    if (set) set.add(wrapped);
    else this.handlers.set(name, new Set([wrapped]));
    return () => this.unregister(name, handler);
  }

  unregister<Payload = unknown>(name: string, handler: CommandHandler<Payload>): void {
    const set = this.handlers.get(name);
    if (!set) return;
    set.delete(handler as CommandHandler);
    if (set.size === 0) this.handlers.delete(name);
  }

  /** 执行命令，返回被调用的处理器数量；无处理器时返回 0。 */
  execute<Payload = unknown>(name: string, payload?: Payload): number {
    const set = this.handlers.get(name);
    if (!set || set.size === 0) return 0;
    let count = 0;
    for (const handler of Array.from(set)) {
      handler(payload);
      count += 1;
    }
    return count;
  }

  has(name: string): boolean {
    return this.handlers.has(name);
  }

  names(): string[] {
    return Array.from(this.handlers.keys()).sort();
  }

  clear(): void {
    this.handlers.clear();
  }
}
