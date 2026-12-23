import { afterEach, beforeEach, spyOn, type Mock } from 'bun:test'

// Both loggers write to the console: silence it, and keep the calls so log text can be compared.
let spies: Mock<(...args: unknown[]) => void>[] = []

/** Call once at the top of a test file that compares log text with legacy's. */
export function silenceConsole(): void {
  beforeEach(() => {
    spies = (['debug', 'info', 'warn', 'error', 'trace'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
  })
  afterEach(() => spies.forEach((s) => s.mockRestore()))
}

/**
 * WARN and ERROR lines written while `fn` ran, without the timestamp (legacy logs DEBUG under bun test, the port does not) and
 * with control characters as spaces (the port's logger writes them so, PORTING.md Logging).
 */
export async function warningsOf<T>(fn: () => T | Promise<T>): Promise<{ result: T; lines: unknown[][] }> {
  spies.forEach((s) => s.mockClear())
  const result = await fn()
  const lines = spies
    .flatMap((s) => s.mock.calls)
    .filter((args) => /^\[[^\]]+\] (WARN|ERROR):$/.test(String(args[0])))
    .map(([prefix, ...rest]) => [String(prefix).replace(/^\[[^\]]+\] /, ''), ...rest.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a.replace(/[\x00-\x1f\x7f]/g, ' ') : a))])
  return { result, lines }
}
