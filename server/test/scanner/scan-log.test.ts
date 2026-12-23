import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { libraries, libraryFolders } from '../../src/db/schema'
import { logger, LogLevel } from '../../src/lib/logger'
import { LibraryScan, ScanLogger } from '../../src/scanner/scan-log'
import type { LibraryWithFolders } from '../../src/services/libraries'
import { FIXTURE_DB } from '../auth/helpers'
import { legacyInstance } from './legacy-models'
import { silenceConsole } from './log-lines'

interface LegacyLog {
  id: string
  elapsed: number
  verbose: boolean
  setData(...args: unknown[]): void
  setComplete(): void
  addLog(level: number, ...args: unknown[]): void
  toJSON(): unknown
}
interface LegacyScan extends LegacyLog {
  resultsAdded: number
  resultsUpdated: number
  resultsMissing: number
  scanResults: unknown
  resultStats: string
  elapsedTimestamp: string
  logFilename: string
  saveLog(): Promise<void>
}
// @ts-expect-error legacy CommonJS, no types
const LegacyLibraryScan = (await import('../../../legacy/server/scanner/LibraryScan')).default as new () => LegacyScan
// @ts-expect-error legacy CommonJS, no types
const LegacyScanLogger = (await import('../../../legacy/server/scanner/ScanLogger')).default as new () => LegacyLog
const legacyGlobal = globalThis as unknown as { MetadataPath?: string }

silenceConsole()

const NOW = new Date('2026-03-04T05:06:07.089Z')
let library: LibraryWithFolders
let root: string
beforeAll(() => {
  const sqlite = new Database(FIXTURE_DB, { readonly: true })
  const db = drizzle(sqlite)
  const row = db.select().from(libraries).all()[0]!
  library = { ...row, folders: db.select().from(libraryFolders).all().filter((f) => f.libraryId === row.id) }
  sqlite.close()
  root = mkdtempSync(join(tmpdir(), 'abs-scan-log-'))
})
afterAll(() => {
  setSystemTime()
  rmSync(root, { recursive: true, force: true })
})

function finish(scan: LegacyLog | LibraryScan | ScanLogger, elapsed = 1234): void {
  setSystemTime(new Date(NOW.valueOf() + elapsed))
  scan.setComplete()
}

function bothScans(): [LibraryScan, LegacyScan] {
  setSystemTime(NOW)
  const port = new LibraryScan()
  port.setData(library)
  const legacy = new LegacyLibraryScan()
  const { folders, ...columns } = library
  legacy.setData(legacyInstance('library', { ...columns, libraryFolders: folders }, ['libraryFolder']))
  legacy.id = port.id
  return [port, legacy]
}

describe('LibraryScan', () => {
  test('oracle: saveLog writes logs/scans/<YYYY-MM-DD>_<id>.txt, the scan and one JSON line per log', async () => {
    const [port, legacy] = bothScans()
    expect(port.id).toMatch(/^[0-9a-f-]{36}$/)
    for (const scan of [port, legacy]) {
      setSystemTime(NOW)
      scan.addLog(LogLevel.DEBUG, 'one', 2, 'three')
      scan.addLog(LogLevel.WARN, 'line\nbreak "quoted"')
      scan.addLog(42, 'odd level')
      scan.resultsAdded = 3
      finish(scan)
    }
    const texts: string[] = []
    for (const [name, save] of [['port', (dir: string) => port.saveLog(dir)], ['legacy', () => legacy.saveLog()]] as const) {
      const metadataPath = join(root, name)
      mkdirSync(join(metadataPath, 'logs'), { recursive: true })
      legacyGlobal.MetadataPath = metadataPath
      try {
        await save(metadataPath)
      } finally {
        delete legacyGlobal.MetadataPath
      }
      expect(port.logFilename).toBe(legacy.logFilename)
      texts.push(readFileSync(join(metadataPath, 'logs', 'scans', legacy.logFilename), 'utf8'))
    }
    expect(texts[0]).toBe(texts[1]!)
    expect(texts[0]!.split('\n').length).toBe(5)
    expect(port.logFilename).toBe(`2026-03-04_${port.id}.txt`)
    // A second save finds the folder there.
    await port.saveLog(join(root, 'port'))
    expect(existsSync(join(root, 'port', 'logs', 'scans', port.logFilename))).toBe(true)
  })

  test.each([
    [0, 0, 0, 0],
    [1, 0, 2, 999],
    [1, 2, 3, 61_000],
    [0, 1, 0, 3_725_400]
  ])('oracle: results with %p added, %p updated, %p missing after %p ms', (added, updated, missing, elapsed) => {
    const results = bothScans().map((scan) => {
      Object.assign(scan, { resultsAdded: added, resultsUpdated: updated, resultsMissing: missing })
      finish(scan, elapsed)
      return JSON.stringify([scan.scanResults, scan.resultStats, scan.elapsedTimestamp])
    })
    expect(results[0]).toBe(results[1]!)
  })
})

describe('oracle: a verbose log also writes to the server log', () => {
  /** The arguments of the DEBUG lines written while `log` is verbose, and nothing when it is not. */
  function debugLines(log: LegacyLog | LibraryScan | ScanLogger): unknown[][] {
    const debug = spyOn(console, 'debug').mockImplementation(() => {})
    try {
      log.addLog(LogLevel.INFO, 'quiet')
      expect(debug).not.toHaveBeenCalled()
      log.verbose = true
      log.addLog(LogLevel.INFO, 'one', 2, { three: 3 })
      return debug.mock.calls.map(([prefix, ...args]) => [String(prefix).replace(/^\[[^\]]+\] /, ''), ...args])
    } finally {
      debug.mockRestore()
    }
  }
  beforeAll(() => logger.useLevel(() => LogLevel.DEBUG))
  afterAll(() => logger.useLevel(() => LogLevel.INFO))

  test('LibraryScan', () => {
    const [port, legacy] = bothScans()
    const lines = debugLines(port)
    expect(lines).toEqual(debugLines(legacy))
    expect(lines).toEqual([['DEBUG:', '[LibraryScan] "Books":', 'one', 2, { three: 3 }]])
  })

  test('ScanLogger', () => {
    const [port, legacy] = [new ScanLogger(), new LegacyScanLogger()]
    for (const log of [port, legacy]) log.setData('libraryItem', 'Item')
    const lines = debugLines(port)
    expect(lines).toEqual(debugLines(legacy))
    expect(lines).toEqual([['DEBUG:', '[Scan] "Item":', 'one', 2, { three: 3 }]])
  })
})

test('oracle: ScanLogger.toJSON', () => {
  setSystemTime(NOW)
  const port = new ScanLogger()
  const legacy = new LegacyScanLogger()
  expect(JSON.stringify(port)).toBe(JSON.stringify(legacy))
  for (const log of [port, legacy]) {
    setSystemTime(NOW)
    log.setData('libraryItem', 'Item')
    finish(log)
  }
  legacy.id = port.id!
  expect(port.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(JSON.stringify(port)).toBe(JSON.stringify(legacy))
})
