// P3-R21: the start-up cleanup's orphan steps against legacy's own `cleanDatabase`. Both start from the same fixture DB with
// the same six orphans planted; legacy cleans its copy on start, `runStartupCleanup` cleans the other; the affected tables
// must end up equal and the warn lines come in the same order.
import { Database } from 'bun:sqlite'
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDb } from '../../server/src/db'
import { runStartupCleanup } from '../../server/src/db/startup-cleanup'
import { startServers } from '../src/servers'

const legacyBuilt = existsSync(path.resolve(import.meta.dir, '../../legacy/dist-server/index.js')) && !!process.env.FFMPEG_PATH && !!process.env.FFPROBE_PATH

const TABLES = ['podcasts', 'podcastEpisodes', 'books', 'bookAuthors', 'bookSeries', 'libraryItems', 'playlistMediaItems', 'collectionBooks', 'series']
const DATE = '2026-12-16 10:00:00.000 +00:00'
const ORPHAN_LINE = /Found (podcast|book|libraryItem|playlistMediaItem|collectionBook|series)\b.* - removing it/

function plantOrphans(file: string) {
  const db = new Database(file)
  try {
    const first = (table: string) => (db.query(`SELECT id FROM ${table} ORDER BY rowid LIMIT 1`).get() as { id: string }).id
    const library = first('libraries')
    db.run('PRAGMA foreign_keys = OFF')
    db.run("INSERT INTO podcasts (id, title, createdAt, updatedAt) VALUES ('pod-orphan', 'Orphan Pod', ?, ?)", [DATE, DATE])
    db.run("INSERT INTO podcastEpisodes (id, title, podcastId, createdAt, updatedAt) VALUES ('ep-orphan', 'Ep', 'pod-orphan', ?, ?)", [DATE, DATE])
    db.run("INSERT INTO books (id, title, createdAt, updatedAt) VALUES ('book-orphan', 'Orphan Book', ?, ?)", [DATE, DATE])
    db.run("INSERT INTO bookAuthors (id, bookId, authorId, createdAt) VALUES ('ba-orphan', 'book-orphan', ?, ?)", [first('authors'), DATE])
    db.run("INSERT INTO bookSeries (id, bookId, seriesId, createdAt) VALUES ('bs-orphan', 'book-orphan', ?, ?)", [first('series'), DATE])
    db.run("INSERT INTO collectionBooks (id, bookId, collectionId, createdAt) VALUES ('cb-of-orphan-book', 'book-orphan', ?, ?)", [first('collections'), DATE])
    db.run("INSERT INTO libraryItems (id, mediaId, mediaType, libraryId, createdAt, updatedAt) VALUES ('li-orphan', 'no-such-media', 'book', ?, ?, ?)", [library, DATE, DATE])
    db.run("INSERT INTO playlistMediaItems (id, mediaItemId, mediaItemType, playlistId, createdAt) VALUES ('pmi-orphan', 'no-such-item', 'book', ?, ?)", [first('playlists'), DATE])
    db.run("INSERT INTO collectionBooks (id, bookId, collectionId, createdAt) VALUES ('cb-orphan', 'no-such-book', ?, ?)", [first('collections'), DATE])
    db.run("INSERT INTO series (id, name, libraryId, createdAt, updatedAt) VALUES ('series-empty', 'Empty Series', ?, ?, ?)", [library, DATE, DATE])
  } finally {
    db.close()
  }
}

function dumpTables(file: string): Record<string, unknown[]> {
  const db = new Database(file, { readonly: true })
  try {
    return Object.fromEntries(TABLES.map((table) => [table, db.query(`SELECT * FROM \`${table}\` ORDER BY rowid`).all()]))
  } finally {
    db.close()
  }
}

describe.skipIf(!legacyBuilt)('start-up cleanup against legacy cleanDatabase (P3-R21)', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'abs-p3-startup-cleanup-'))
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))

  test('orphan steps leave the same rows as legacy, warn lines in the same order', async () => {
    const ours = path.join(scratch, 'absdatabase.sqlite')
    const { legacy, stop } = await startServers({
      only: 'legacy',
      area: 'startup-cleanup',
      onStep: (step, dirs) => {
        if (step !== 'prepare:legacy' || !dirs) return
        const file = path.join(dirs.configDir, 'absdatabase.sqlite')
        plantOrphans(file)
        // The same planted DB (build roots already rewritten), before legacy touches it.
        copyFileSync(file, ours)
      }
    })
    let legacyTables: Record<string, unknown[]>
    let legacyLines: string[]
    try {
      // Healthy means listening, which legacy does only after `Database.init` (and so `cleanDatabase`) finished.
      legacyTables = dumpTables(path.join(legacy.configDir, 'absdatabase.sqlite'))
      legacyLines = readFileSync(legacy.logFile, 'utf8')
        .split('\n')
        .filter((line) => line.includes('WARN') && ORPHAN_LINE.test(line))
        .map((line) => ORPHAN_LINE.exec(line)![0])
    } finally {
      await stop()
    }

    const sqlite = new Database(ours)
    sqlite.run('PRAGMA foreign_keys = ON')
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const info = spyOn(console, 'info').mockImplementation(() => {})
    let ourLines: string[]
    try {
      await runStartupCleanup(createDb(sqlite))
      ourLines = warn.mock.calls.map((call) => String(call[1])).filter((line) => ORPHAN_LINE.test(line))
    } finally {
      warn.mockRestore()
      info.mockRestore()
      sqlite.close()
    }

    expect(ourLines).toEqual([
      'Found podcast "Orphan Pod" with no libraryItem - removing it',
      'Found book "Orphan Book" with no libraryItem - removing it',
      'Found libraryItem "li-orphan" with no media - removing it',
      'Found playlistMediaItem with no book or podcastEpisode - removing it',
      'Found collectionBook with no book - removing it',
      'Found series "Empty Series" with no books - removing it'
    ])
    expect(legacyLines).toEqual(ourLines)
    expect(dumpTables(ours)).toEqual(legacyTables)
  }, 120_000)
})
