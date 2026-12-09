/** `setTimeout` takes at most a 32-bit signed integer of milliseconds; longer waits are chained. */
const MAX_DELAY = 2 ** 31 - 1

/**
 * Legacy `utils/longTimeout.js`: runs `cb` after `ms`, however long. Starts at construction. The timer is unref'd, so a pending
 * wait never keeps the process (or a test run) alive; `clear()` cancels it.
 */
export class LongTimeout {
  private remaining: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private cleared = false

  constructor(
    ms: number,
    private readonly cb: () => void
  ) {
    this.remaining = ms
    this.step()
  }

  clear(): void {
    this.cleared = true
    clearTimeout(this.timer ?? undefined)
  }

  private step = (): void => {
    if (this.cleared) return
    if (this.remaining > 0) {
      const delay = Math.min(this.remaining, MAX_DELAY)
      this.remaining -= delay
      this.timer = setTimeout(this.step, delay)
      this.timer.unref?.()
      return
    }
    this.cb()
  }
}
