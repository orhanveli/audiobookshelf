import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { LogEntry } from '../../lib/log-sinks'
import { logger, LogLevel, timestamp } from '../../lib/logger'
import type { SettingsService } from '../settings'

const TAG = '[LogManager]'

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false
  )

/** Legacy `objects/DailyLog.js`: one `logs/daily/YYYY-MM-DD.txt` (local date) of JSON lines, and its entries in memory. */
class DailyLog {
  readonly id: string
  readonly filename: string
  readonly fullPath: string
  logs: LogEntry[] = []

  constructor(
    dir: string,
    now: Date,
    private readonly metadataPath: string
  ) {
    this.id = timestamp(now).slice(0, 10)
    this.filename = `${this.id}.txt`
    this.fullPath = join(dir, this.filename)
  }

  // Appended synchronously (legacy appends async behind a lock): lines stay in order, and a FATAL line logged right
  // before `process.exit(1)` still lands, as legacy's awaited `Logger.fatal` does.
  appendLog(entry: LogEntry): void {
    this.logs.push(entry)
    try {
      appendFileSync(this.fullPath, JSON.stringify(entry) + '\n')
    } catch (error) {
      // Silent when the whole metadata dir is gone: its app is gone too (a test app's temp dir after the test).
      if (existsSync(this.metadataPath)) logger.raw('log', `[DailyLog] Append log failed: ${(error as Error).message}`)
    }
  }

  /** Parses the file's lines; bad (or empty) lines are dropped and the file re-saved without them. */
  async loadLogs(): Promise<void> {
    if (!(await exists(this.fullPath))) {
      logger.raw('error', 'Daily log does not exist')
      return
    }
    let text = ''
    try {
      text = await readFile(this.fullPath, 'utf8')
    } catch (error) {
      logger.error(`[FileUtils] ReadTextFile error ${error}`)
    }
    let lines = text.split(/\r?\n/)
    if (lines.length && !lines[lines.length - 1]) lines = lines.slice(0, -1)
    let hasFailures = false
    const logs: LogEntry[] = []
    for (const line of lines) {
      if (!line) {
        hasFailures = true
        continue
      }
      try {
        // Legacy drops a line that parses to a falsy value (`null`, `0`, ...) with `.filter(l => !!l)`, without re-saving.
        const parsed = JSON.parse(line)
        if (parsed) logs.push(parsed)
      } catch (error) {
        logger.raw('error', 'Failed to parse log line', line, error)
        hasFailures = true
      }
    }
    this.logs = logs
    if (hasFailures) {
      await writeFile(this.fullPath, logs.map((l) => JSON.stringify(l)).join('\n') + '\n')
      logger.raw('log', 'Re-Saved log file to remove bad lines')
    }
    logger.debug(`[DailyLog] ${this.id}: Loaded ${this.logs.length} Logs`)
  }
}

/**
 * Legacy `managers/LogManager.js`: the daily log files under `metadata/logs/daily` and the crash log. Entries come from
 * `logSinks.useFile` (`areas/admin.ts`); `init` runs once at startup and buffers what was logged before it.
 */
export class DailyLogManager {
  private readonly dailyLogPath: string
  private readonly scanLogPath: string
  private currentDailyLog: DailyLog | null = null
  private dailyLogBuffer: LogEntry[] = []
  private dailyLogFiles: string[] = []

  constructor(private readonly deps: { metadataPath: string; settings: SettingsService; now?: () => Date }) {
    this.dailyLogPath = join(deps.metadataPath, 'logs', 'daily')
    this.scanLogPath = join(deps.metadataPath, 'logs', 'scans')
  }

  private get loggerDailyLogsToKeep(): number {
    return this.deps.settings.serverSettings.loggerDailyLogsToKeep || 7
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  /** Creates the log dirs, deletes the oldest daily files beyond `loggerDailyLogsToKeep`, opens today's file. */
  async init(): Promise<void> {
    try {
      await mkdir(this.dailyLogPath, { recursive: true })
      await mkdir(this.scanLogPath, { recursive: true })
    } catch (error) {
      logger.raw('error', `[LogManager] Failed to create log directories at "${this.dailyLogPath}": ${(error as Error).message}`)
      throw new Error(`[LogManager] Failed to create log directories at "${this.dailyLogPath}"`, { cause: error })
    }

    for (const file of await readdir(this.dailyLogPath)) {
      if (extname(file) === '.txt') {
        logger.debug('Daily Log file found', file)
        this.dailyLogFiles.push(file)
      } else {
        logger.debug(TAG, 'Unknown File in Daily log files dir', file)
      }
    }
    this.dailyLogFiles.sort()

    const extra = this.dailyLogFiles.length - this.loggerDailyLogsToKeep
    for (const file of this.dailyLogFiles.slice(0, Math.max(extra, 0))) await this.removeLogFile(file)

    const today = new DailyLog(this.dailyLogPath, this.now(), this.deps.metadataPath)
    logger.info(TAG, `Init current daily log filename: ${today.filename}`)
    this.currentDailyLog = today
    if (this.dailyLogFiles.includes(today.filename)) {
      logger.debug(TAG, `Daily log file already exists - set in Logger`)
      await today.loadLogs()
    } else {
      this.dailyLogFiles.push(today.filename)
    }

    const buffered = this.dailyLogBuffer
    this.dailyLogBuffer = []
    for (const entry of buffered) today.appendLog(entry)
  }

  private async removeLogFile(filename: string): Promise<void> {
    const fullPath = join(this.dailyLogPath, filename)
    if (!(await exists(fullPath))) {
      logger.error(TAG, 'Invalid log dne ' + fullPath)
      this.dailyLogFiles = this.dailyLogFiles.filter((f) => f !== filename)
      return
    }
    try {
      await unlink(fullPath)
      logger.info(TAG, 'Removed daily log: ' + filename)
      this.dailyLogFiles = this.dailyLogFiles.filter((f) => f !== filename)
    } catch {
      logger.error(TAG, 'Failed to unlink log file ' + fullPath)
    }
  }

  logToFile(entry: LogEntry): void {
    if (entry.level === LogLevel.FATAL) this.logCrashToFile(entry)
    if (!this.currentDailyLog) {
      this.dailyLogBuffer.push(entry)
      return
    }
    const now = this.now()
    if (this.currentDailyLog.id !== timestamp(now).slice(0, 10)) {
      // Legacy does not add the new file to `dailyLogFiles` (porting/admin.md); a restart picks it up.
      this.currentDailyLog = new DailyLog(this.dailyLogPath, now, this.deps.metadataPath)
      if (this.dailyLogFiles.length > this.loggerDailyLogsToKeep) void this.removeLogFile(this.dailyLogFiles[0]!)
    }
    this.currentDailyLog.appendLog(entry)
  }

  private logCrashToFile(entry: LogEntry): void {
    const logsDir = join(this.deps.metadataPath, 'logs')
    // As in `appendLog`: a metadata dir that is gone is not re-created.
    if (!existsSync(this.deps.metadataPath)) return
    try {
      mkdirSync(logsDir, { recursive: true })
      appendFileSync(join(logsDir, 'crash_logs.txt'), JSON.stringify(entry) + '\n')
    } catch (error) {
      logger.raw('log', `[LogManager] Failed to write the crash log: ${(error as Error).message}`)
    }
  }

  /** The current day's last 5000 entries. Before `init` legacy returns `''`; unreachable here, `buildDeps` awaits `init` before serving. */
  getMostRecentCurrentDailyLogs(): LogEntry[] {
    return this.currentDailyLog?.logs.slice(-5000) ?? []
  }
}
