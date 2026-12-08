/** Same numbers as legacy `LogLevel` (`utils/constants.js`); `serverSettings.logLevel` stores one of them. */
export const LogLevel = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5, NOTE: 6 } as const

// Control characters (newline, escape, NUL, DEL, ...) in text that may come from a client.
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/g

const pad = (n: number, width = 2) => String(n).padStart(width, '0')
// Legacy `Logger.timestamp`: local time, `YYYY-MM-DD HH:mm:ss.SSS`.
const timestamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`

type ConsoleMethod = 'debug' | 'info' | 'warn' | 'error'

/**
 * Legacy `Logger` API (`trace` ... `fatal`) on the console, with the legacy line shape `[timestamp] LEVEL:` followed by the
 * arguments (operators feed these lines to fail2ban/CrowdSec, so the prefix must not change).
 *
 * The level is read from `serverSettings.logLevel` on every call (see `useLevel`), so a settings change applies at once.
 * A level below the setting is dropped; `fatal` always passes, as in legacy.
 * String arguments have control characters replaced by spaces: a client-controlled name must not forge a second log line.
 * Pass an `Error` or object as its own argument to keep its multi-line form; only strings are cleaned.
 *
 * shortcut: console only. Legacy also writes daily log files under `metadata/logs` and streams to admin sockets; those
 * sinks come with the Logger/DailyLogManager port in Plan 2 (R25). Call sites will not change. `trace` uses console.debug
 * (legacy's console.trace prints a stack for every line).
 */
export class Logger {
  constructor(
    private level: () => number = () => LogLevel.INFO,
    private readonly out: Console = console,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Where the current level comes from; `composition.ts` points it at the settings once they are loaded. */
  useLevel(level: () => number): void {
    this.level = level
  }

  private write(level: number, name: string, method: ConsoleMethod, args: unknown[]): void {
    if (level < LogLevel.FATAL && level < this.level()) return
    // `this.out[method]` is looked up per call so a spy on `console` sees it.
    this.out[method](`[${timestamp(this.now())}] ${name}:`, ...args.map((a) => (typeof a === 'string' ? a.replace(CONTROL_CHARACTERS, ' ') : a)))
  }

  trace(...args: unknown[]): void {
    this.write(LogLevel.TRACE, 'TRACE', 'debug', args)
  }
  debug(...args: unknown[]): void {
    this.write(LogLevel.DEBUG, 'DEBUG', 'debug', args)
  }
  info(...args: unknown[]): void {
    this.write(LogLevel.INFO, 'INFO', 'info', args)
  }
  warn(...args: unknown[]): void {
    this.write(LogLevel.WARN, 'WARN', 'warn', args)
  }
  error(...args: unknown[]): void {
    this.write(LogLevel.ERROR, 'ERROR', 'error', args)
  }
  fatal(...args: unknown[]): void {
    this.write(LogLevel.FATAL, 'FATAL', 'error', args)
  }
}

/** The process-wide logger, like legacy's global `Logger`. Tests build their own `Logger`. */
export const logger = new Logger()
