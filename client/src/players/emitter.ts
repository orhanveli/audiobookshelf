/** Events both players emit to `PlayerHandler` (legacy used Node's `EventEmitter`). */
export type PlayerState = 'IDLE' | 'LOADING' | 'LOADED' | 'PLAYING' | 'PAUSED' | 'BUFFERING' | (string & {})

export interface PlayerEvents {
  stateChange: (state: PlayerState) => void
  timeupdate: (time: number) => void
  buffertimeUpdate: (time: number) => void
  error: (error: unknown) => void
  finished: () => void
}

export class PlayerEmitter {
  private listeners: { [E in keyof PlayerEvents]?: PlayerEvents[E][] } = {}

  on<E extends keyof PlayerEvents>(event: E, listener: PlayerEvents[E]): void {
    const list = (this.listeners[event] ??= []) as PlayerEvents[E][]
    list.push(listener)
  }

  protected emit<E extends keyof PlayerEvents>(event: E, ...args: Parameters<PlayerEvents[E]>): void {
    for (const l of this.listeners[event] ?? []) (l as (...a: Parameters<PlayerEvents[E]>) => void)(...args)
  }
}
