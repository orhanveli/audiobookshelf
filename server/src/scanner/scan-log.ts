// Legacy scanner/ScanLogger.js and scanner/LibraryScan.js.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { elapsedPretty } from '../lib/elapsed-pretty'
import { pathExists } from '../lib/legacy-utils'
import { logger, LogLevel, timestamp } from '../lib/logger'
import type { LibraryWithFolders } from '../services/libraries'

/** What the scanners need from either log. */
export interface ScanLog {
  verbose: boolean
  authorsRemovedFromBooks: string[]
  authorsNumBooksChangedIds: Set<string>
  seriesRemovedFromBooks: string[]
  /** `level` is a `LogLevel`. */
  addLog(level: number, ...args: unknown[]): void
}

interface ScanLogEntry {
  timestamp: string
  message: string
  levelName: string
  level: number
}

const levelName = (level: number): string => Object.entries(LogLevel).find(([, value]) => value === level)?.[0] ?? 'UNKNOWN'

abstract class BaseScanLog implements ScanLog {
  verbose = false
  authorsRemovedFromBooks: string[] = []
  authorsNumBooksChangedIds = new Set<string>()
  seriesRemovedFromBooks: string[] = []

  protected type: string | null = null
  protected startedAt: number | null = null
  protected finishedAt: number | null = null
  protected elapsed: number | null = null
  protected readonly logs: ScanLogEntry[] = []

  /** Starts a verbose line on the server log. */
  protected abstract get logPrefix(): string

  setComplete(): void {
    this.finishedAt = Date.now()
    this.elapsed = this.finishedAt - this.startedAt!
  }

  addLog(level: number, ...args: unknown[]): void {
    if (this.verbose) logger.debug(this.logPrefix, ...args)
    this.logs.push({ timestamp: new Date().toISOString(), message: args.join(' '), levelName: levelName(level), level })
  }
}

/** The log of a single item's scan; never saved. */
export class ScanLogger extends BaseScanLog {
  id: string | null = null
  private name: string | null = null

  protected get logPrefix(): string {
    return `[Scan] "${this.name}":`
  }

  setData(type: string, name: string): void {
    this.id = crypto.randomUUID()
    this.type = type
    this.name = name
    this.startedAt = Date.now()
  }

  toJSON(): unknown {
    return { id: this.id, type: this.type, name: this.name, startedAt: this.startedAt, finishedAt: this.finishedAt, elapsed: this.elapsed }
  }
}

/** A library scan: its results and its log. `setData` comes first. */
export class LibraryScan extends BaseScanLog {
  readonly id: string = crypto.randomUUID()
  library!: LibraryWithFolders
  resultsMissing = 0
  resultsAdded = 0
  resultsUpdated = 0
  /** Names the item being scanned, for the log line of an error thrown meanwhile. */
  failureItem: string | null = null

  protected get logPrefix(): string {
    return `[LibraryScan] "${this.library.name}":`
  }

  setData(library: LibraryWithFolders, type: 'scan' = 'scan'): void {
    this.type = type
    this.library = library
    this.startedAt = Date.now()
  }

  get resultStats(): string {
    return `${this.resultsAdded} Added | ${this.resultsUpdated} Updated | ${this.resultsMissing} Missing`
  }

  /** `m:ss` or `h:mm:ss` (legacy `secondsToTimestamp`). */
  get elapsedTimestamp(): string {
    const seconds = Math.floor(this.elapsed! / 1000)
    const minutes = Math.floor(seconds / 60)
    const hours = Math.floor(minutes / 60)
    const pad = (n: number) => String(n).padStart(2, '0')
    return hours ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`
  }

  /** The local date, as the daily logs. */
  get logFilename(): string {
    return `${timestamp(new Date()).slice(0, 10)}_${this.id}.txt`
  }

  get scanResults(): unknown {
    const changes: string[] = []
    if (this.resultsAdded) changes.push(`${this.resultsAdded} added`)
    if (this.resultsUpdated) changes.push(`${this.resultsUpdated} updated`)
    if (this.resultsMissing) changes.push(`${this.resultsMissing} missing`)
    return {
      added: this.resultsAdded,
      updated: this.resultsUpdated,
      missing: this.resultsMissing,
      elapsed: this.elapsed,
      text: `${changes.join(', ') || 'No changes needed'} (${elapsedPretty(this.elapsed! / 1000)})`
    }
  }

  toJSON(): unknown {
    const { folders, ...library } = this.library
    return {
      id: this.id,
      type: this.type,
      library: { ...library, libraryFolders: folders },
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      elapsed: this.elapsed,
      resultsAdded: this.resultsAdded,
      resultsUpdated: this.resultsUpdated,
      resultsMissing: this.resultsMissing
    }
  }

  /** Writes `<metadata>/logs/scans/<logFilename>`: the scan, then one JSON line per log. `<metadata>/logs` exists since startup. */
  async saveLog(metadataPath: string): Promise<void> {
    const scanLogDir = join(metadataPath, 'logs', 'scans')
    if (!(await pathExists(scanLogDir))) await mkdir(scanLogDir)
    const outputPath = join(scanLogDir, this.logFilename)
    await writeFile(outputPath, [this, ...this.logs].map((line) => JSON.stringify(line)).join('\n') + '\n')
    logger.info(`[LibraryScan] Scan log saved "${outputPath}"`)
  }
}
