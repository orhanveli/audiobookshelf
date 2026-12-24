import { inspect } from 'node:util'
import type { LogEntry } from './log-sinks'
import { isStopReason } from './outgoing'

/** Same numbers as legacy `LogLevel` (`utils/constants.js`); `serverSettings.logLevel` stores one of them. */
export const LogLevel = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5, NOTE: 6 } as const

// Control characters (newline, escape, NUL, DEL, ...) in text that may come from a client.
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/g

const pad = (n: number, width = 2) => String(n).padStart(width, '0')
/** Legacy `Logger.timestamp`: local time, `YYYY-MM-DD HH:mm:ss.SSS`. */
export const timestamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`

type ConsoleMethod = 'log' | 'debug' | 'info' | 'warn' | 'error'

// Legacy `Logger.source`: the `file:line` of the stack frame that called `info()` etc. (frames: Error, callerSource, write, info, caller).
const callerSource = () => (new Error().stack?.split('\n')[4] ?? '').replace(/^.*\/([^/:]*:[0-9]*):[0-9]*\)*/, '$1')

/**
 * Legacy `Logger` API (`trace` ... `fatal`) on the console, with the legacy line shape `[timestamp] LEVEL:` followed by the
 * arguments (operators feed these lines to fail2ban/CrowdSec, so the prefix must not change).
 *
 * The level is read from `serverSettings.logLevel` on every call (see `useLevel`), so a settings change applies at once.
 * A level below the setting is dropped; `fatal` always passes, as in legacy.
 * String arguments have control characters replaced by spaces: a client-controlled name must not forge a second log line.
 * Pass an `Error` or object as its own argument to keep its multi-line form; only strings are cleaned.
 *
 * A line that passes the level also goes to every sink (`addSink`) as a legacy log entry: `lib/log-sinks.ts` hands it to the
 * admin socket listeners and the daily log files (R25). `trace` uses console.debug (legacy's console.trace prints a stack
 * for every line).
 */
export class Logger {
  constructor(
    private level: () => number = () => LogLevel.INFO,
    private readonly out: Console = console,
    private readonly now: () => Date = () => new Date()
  ) {}

  private readonly sinks: ((entry: LogEntry) => void)[] = []

  /** Where the current level comes from; `composition.ts` points it at the settings once they are loaded. */
  useLevel(level: () => number): void {
    this.level = level
  }

  /** Receives every line that passes the level, after the console (legacy `#logToFileAndListeners`). */
  addSink(sink: (entry: LogEntry) => void): void {
    this.sinks.push(sink)
  }

  private write(level: number, name: string, method: ConsoleMethod, args: unknown[]): void {
    if (level < LogLevel.FATAL && level < this.level()) return
    const time = timestamp(this.now())
    // `this.out[method]` is looked up per call so a spy on `console` sees it.
    this.out[method](`[${time}] ${name}:`, ...args.map((a) => (typeof a === 'string' ? a.replace(CONTROL_CHARACTERS, ' ') : a)))
    if (!this.sinks.length) return
    // The original arguments: a JSON line or a socket message cannot be split into a forged second line.
    const entry: LogEntry = { timestamp: time, source: callerSource(), message: args.map((a) => (typeof a === 'string' ? a : inspect(a))).join(' '), levelName: name, level }
    for (const sink of this.sinks) sink(entry)
  }

  trace(...args: unknown[]): void {
    this.write(LogLevel.TRACE, 'TRACE', 'debug', args)
  }
  /**
   * A console line with no level, no `[timestamp] LEVEL:` prefix and no sinks: legacy's plain `console.*` calls, and the log
   * writers' own failures (logging those through the sinks would loop). Strings are cleaned like the levelled lines.
   */
  raw(method: 'log' | 'debug' | 'info' | 'warn' | 'error', ...args: unknown[]): void {
    this.out[method](...args.map((a) => (typeof a === 'string' ? a.replace(CONTROL_CHARACTERS, ' ') : a)))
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
  /** A request that the stop has ended is no error: debug. */
  error(...args: unknown[]): void {
    if (args.some(isStopReason)) return this.write(LogLevel.DEBUG, 'DEBUG', 'debug', args)
    this.write(LogLevel.ERROR, 'ERROR', 'error', args)
  }
  fatal(...args: unknown[]): void {
    this.write(LogLevel.FATAL, 'FATAL', 'error', args)
  }
  /** Always passes, like `fatal` (NOTE is above FATAL); console.log. */
  note(...args: unknown[]): void {
    this.write(LogLevel.NOTE, 'NOTE', 'log', args)
  }
}

/** The process-wide logger, like legacy's global `Logger`. Tests build their own `Logger`. */
export const logger = new Logger()
