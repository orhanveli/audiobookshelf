import { logger, LogLevel, type Logger } from './logger'

/** Legacy `LogObject` (`managers/LogManager.js`): one line in a daily log file and one socket `log` message. */
export interface LogEntry {
  timestamp: string
  source: string
  message: string
  levelName: string
  level: number
}

type Send = (entry: LogEntry) => void

// shortcut: entries logged before the first file sink attaches are kept up to this many; startup logs far fewer.
const MAX_PENDING = 1000

/**
 * Where log lines go besides the console (legacy `Logger.#logToFileAndListeners`, R25): admin sockets that asked for them
 * (`set_log_listener`, `SocketAuthority.js:205-218`, wired in Plan 3) and the daily log files.
 * Only lines that pass the global level arrive here (`Logger.write`).
 */
export class LogSinks {
  // Insertion order, and `set` on a known socket keeps its place, like legacy's splice.
  private readonly listeners = new Map<string, { level: number; send: Send }>()
  private file: Send | null = null
  private pending: LogEntry[] = []

  constructor(logger: Logger) {
    logger.addSink((entry) => this.deliver(entry))
  }

  /** Legacy `Logger.addSocketListener`: a socket that sends `set_log_listener` again gets the new level. */
  addListener(socketId: string, level: number, send: Send): void {
    this.listeners.set(socketId, { level, send })
  }

  removeListener(socketId: string): void {
    this.listeners.delete(socketId)
  }

  /**
   * The daily log writer (legacy `Logger.logManager = new LogManager()`). One per process: a newer one replaces the older,
   * so apps built in tests do not pile up writers. Entries logged before the first one arrive now.
   */
  useFile(write: Send): void {
    this.file = write
    const pending = this.pending
    this.pending = []
    for (const entry of pending) write(entry)
  }

  private deliver(entry: LogEntry): void {
    for (const { level, send } of this.listeners.values()) if (entry.level >= LogLevel.FATAL || entry.level >= level) send(entry)
    if (this.file) this.file(entry)
    else if (this.pending.length < MAX_PENDING) this.pending.push(entry)
  }
}

/** The process-wide sinks of `logger`. */
export const logSinks = new LogSinks(logger)
