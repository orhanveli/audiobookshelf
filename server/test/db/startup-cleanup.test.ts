import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { createDb, type Db } from '../../src/db'
import { formatSequelizeDate } from '../../src/db/types'
import {
  cleanupExpiredSessions,
  deactivateExpiredApiKeys,
  removeBooksWithNoLibraryItem,
  removeCollectionBooksWithNoBook,
  removeDuplicateMediaProgress,
  removeEmptySeries,
  removeLibraryItemsWithNoMedia,
  removePlaylistMediaItemsWithNoMediaItem,
  removePodcastsWithNoLibraryItem,
  runStartupCleanup
} from '../../src/db/startup-cleanup'
import { logs, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// Fixed so the fixture's sessions (they expire in 2027) stay live whatever day the test runs.
const NOW = new Date('2026-12-16T12:00:00.000Z')
const DATE = '2026-12-16 10:00:00.000 +00:00'
const PAST = '2026-12-15 10:00:00.000 +00:00'
const FUTURE = '2027-06-01 10:00:00.000 +00:00'

async function fixture() {
  const { deps } = await makeApp({ fixture: true })
  const sqlite = deps.sqlite
  // Start-up lines from `buildDeps` are not the cleanup's.
  for (const level of ['error', 'warn', 'info'] as const) logs[level].mockClear()
  const first = (table: string) => (sqlite.query(`SELECT id FROM ${table} ORDER BY rowid LIMIT 1`).get() as { id: string }).id
  return {
    db: deps.db,
    sqlite,
    ids: { library: first('libraries'), author: first('authors'), series: first('series'), collection: first('collections'), playlist: first('playlists'), user: first('users') }
  }
}

/** Every row of every table, in rowid order. */
function dump(sqlite: Database): Record<string, unknown[]> {
  const tables = sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]
  return Object.fromEntries(tables.map(({ name }) => [name, sqlite.query(`SELECT * FROM \`${name}\` ORDER BY rowid`).all()]))
}

const warnLines = () => logs.warn.mock.calls.map((call) => call[1])
const infoLines = () => logs.info.mock.calls.map((call) => call[1])

describe('orphan steps (P3-R21)', () => {
  test('a clean fixture: every step answers 0 and logs nothing', async () => {
    const { db } = await fixture()
    const steps = [removePodcastsWithNoLibraryItem, removeBooksWithNoLibraryItem, removeLibraryItemsWithNoMedia, removePlaylistMediaItemsWithNoMediaItem, removeCollectionBooksWithNoBook, removeEmptySeries, removeDuplicateMediaProgress]
    for (const step of steps) expect(await step(db)).toBe(0)
    expect(await cleanupExpiredSessions(db, NOW)).toBe(0)
    expect(await deactivateExpiredApiKeys(db, NOW)).toBe(0)
    expect(logs.warn).not.toHaveBeenCalled()
    expect(logs.info).not.toHaveBeenCalled()
    expect(logs.error).not.toHaveBeenCalled()
  })

  test('a podcast with no library item is removed with its episodes', async () => {
    const { db, sqlite } = await fixture()
    const before = dump(sqlite)
    sqlite.run('INSERT INTO podcasts (id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?)', ['pod-orphan', 'Orphan Pod', DATE, DATE])
    sqlite.run('INSERT INTO podcastEpisodes (id, title, podcastId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)', ['ep-orphan', 'Ep', 'pod-orphan', DATE, DATE])
    expect(await removePodcastsWithNoLibraryItem(db)).toBe(1)
    expect(warnLines()).toEqual(['Found podcast "Orphan Pod" with no libraryItem - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })

  test('a podcast whose only library item is a book item is an orphan (the mediaType scope)', async () => {
    const { db, sqlite, ids } = await fixture()
    sqlite.run('INSERT INTO podcasts (id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?)', ['pod-scope', 'Scoped', DATE, DATE])
    sqlite.run("INSERT INTO libraryItems (id, mediaId, mediaType, libraryId, createdAt, updatedAt) VALUES ('li-scope', 'pod-scope', 'book', ?, ?, ?)", [ids.library, DATE, DATE])
    expect(await removePodcastsWithNoLibraryItem(db)).toBe(1)
    // The item side of the join carries no scope: the item still finds its media until the podcast is gone.
    expect(sqlite.query("SELECT id FROM libraryItems WHERE id = 'li-scope'").all()).toEqual([{ id: 'li-scope' }])
  })

  test('a book with no library item is removed with its authors, series and collection links', async () => {
    const { db, sqlite, ids } = await fixture()
    const before = dump(sqlite)
    sqlite.run('INSERT INTO books (id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?)', ['book-orphan', 'Orphan Book', DATE, DATE])
    sqlite.run('INSERT INTO bookAuthors (id, bookId, authorId, createdAt) VALUES (?, ?, ?, ?)', ['ba-orphan', 'book-orphan', ids.author, DATE])
    sqlite.run('INSERT INTO bookSeries (id, bookId, seriesId, createdAt) VALUES (?, ?, ?, ?)', ['bs-orphan', 'book-orphan', ids.series, DATE])
    sqlite.run('INSERT INTO collectionBooks (id, bookId, collectionId, createdAt) VALUES (?, ?, ?, ?)', ['cb-orphan', 'book-orphan', ids.collection, DATE])
    expect(await removeBooksWithNoLibraryItem(db)).toBe(1)
    expect(warnLines()).toEqual(['Found book "Orphan Book" with no libraryItem - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })

  test('a library item with no media is removed', async () => {
    const { db, sqlite, ids } = await fixture()
    const before = dump(sqlite)
    sqlite.run("INSERT INTO libraryItems (id, mediaId, mediaType, libraryId, createdAt, updatedAt) VALUES ('li-orphan', 'no-such-media', 'book', ?, ?, ?)", [ids.library, DATE, DATE])
    expect(await removeLibraryItemsWithNoMedia(db)).toBe(1)
    expect(warnLines()).toEqual(['Found libraryItem "li-orphan" with no media - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })

  test('a playlist item with no book or episode is removed', async () => {
    const { db, sqlite, ids } = await fixture()
    const before = dump(sqlite)
    sqlite.run("INSERT INTO playlistMediaItems (id, mediaItemId, mediaItemType, playlistId, createdAt) VALUES ('pmi-orphan', 'no-such-item', 'book', ?, ?)", [ids.playlist, DATE])
    expect(await removePlaylistMediaItemsWithNoMediaItem(db)).toBe(1)
    expect(warnLines()).toEqual(['Found playlistMediaItem with no book or podcastEpisode - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })

  test('a collection book with no book is removed', async () => {
    const { db, sqlite, ids } = await fixture()
    const before = dump(sqlite)
    sqlite.run('PRAGMA foreign_keys = OFF')
    sqlite.run("INSERT INTO collectionBooks (id, bookId, collectionId, createdAt) VALUES ('cb-orphan', 'no-such-book', ?, ?)", [ids.collection, DATE])
    sqlite.run('PRAGMA foreign_keys = ON')
    expect(await removeCollectionBooksWithNoBook(db)).toBe(1)
    expect(warnLines()).toEqual(['Found collectionBook with no book - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })

  test('a series with no books is removed', async () => {
    const { db, sqlite, ids } = await fixture()
    const before = dump(sqlite)
    sqlite.run("INSERT INTO series (id, name, libraryId, createdAt, updatedAt) VALUES ('series-empty', 'Empty Series', ?, ?, ?)", [ids.library, DATE, DATE])
    expect(await removeEmptySeries(db)).toBe(1)
    expect(warnLines()).toEqual(['Found series "Empty Series" with no books - removing it'])
    expect(dump(sqlite)).toEqual(before)
  })
})

describe('removeDuplicateMediaProgress', () => {
  const insert = (sqlite: Database, id: string, userId: string, mediaItemId: string, updatedAt: string) =>
    sqlite.run("INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, userId, createdAt, updatedAt) VALUES (?, ?, 'book', ?, ?, ?)", [id, mediaItemId, userId, DATE, updatedAt])
  const ids = (sqlite: Database, mediaItemId: string) => (sqlite.query('SELECT id FROM mediaProgresses WHERE mediaItemId = ? ORDER BY id').all(mediaItemId) as { id: string }[]).map((r) => r.id)

  test('keeps the newest updatedAt and names the mediaItemId', async () => {
    const { db, sqlite, ids: f } = await fixture()
    insert(sqlite, 'mp-old', f.user, 'item-dup', PAST)
    insert(sqlite, 'mp-new', f.user, 'item-dup', DATE)
    expect(await removeDuplicateMediaProgress(db)).toBe(1)
    expect(ids(sqlite, 'item-dup')).toEqual(['mp-new'])
    expect(warnLines()).toEqual(['Found duplicate mediaProgress for mediaItem "item-dup" - removing it'])
  })

  test('equal updatedAt: the higher id is removed', async () => {
    const { db, sqlite, ids: f } = await fixture()
    insert(sqlite, 'mp-b', f.user, 'item-tie', DATE)
    insert(sqlite, 'mp-a', f.user, 'item-tie', DATE)
    expect(await removeDuplicateMediaProgress(db)).toBe(1)
    expect(ids(sqlite, 'item-tie')).toEqual(['mp-a'])
  })

  test('the same item for two users is kept', async () => {
    const { db, sqlite } = await fixture()
    const [u1, u2] = (sqlite.query('SELECT id FROM users ORDER BY rowid LIMIT 2').all() as { id: string }[]).map((r) => r.id)
    insert(sqlite, 'mp-u1', u1!, 'item-two', PAST)
    insert(sqlite, 'mp-u2', u2!, 'item-two', DATE)
    expect(await removeDuplicateMediaProgress(db)).toBe(0)
    expect(ids(sqlite, 'item-two')).toEqual(['mp-u1', 'mp-u2'])
    expect(logs.warn).not.toHaveBeenCalled()
  })
})

describe('expiry helpers', () => {
  test('cleanupExpiredSessions deletes only the expired session and logs the count', async () => {
    const { db, sqlite, ids } = await fixture()
    const insert = (id: string, expiresAt: string) =>
      sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES (?, 'rt', ?, ?, ?, ?)", [id, expiresAt, ids.user, DATE, DATE])
    insert('s-expired', PAST)
    insert('s-live', FUTURE)
    expect(await cleanupExpiredSessions(db, NOW)).toBe(1)
    expect(sqlite.query("SELECT id FROM sessions WHERE id IN ('s-expired', 's-live')").all()).toEqual([{ id: 's-live' }])
    expect(infoLines()).toEqual(['[Database] Cleaned up 1 expired sessions'])
  })

  test('deactivateExpiredApiKeys deactivates only active expired keys and bumps their updatedAt', async () => {
    const { db, sqlite, ids } = await fixture()
    const insert = (id: string, isActive: number, expiresAt: string) =>
      sqlite.run('INSERT INTO apiKeys (id, name, isActive, expiresAt, userId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, id, isActive, expiresAt, ids.user, DATE, DATE])
    insert('k-active-expired', 1, PAST)
    insert('k-inactive-expired', 0, PAST)
    insert('k-active-live', 1, FUTURE)
    expect(await deactivateExpiredApiKeys(db, NOW)).toBe(1)
    expect(sqlite.query("SELECT id, isActive, updatedAt FROM apiKeys WHERE id LIKE 'k-%' ORDER BY rowid").all()).toEqual([
      { id: 'k-active-expired', isActive: 0, updatedAt: formatSequelizeDate(NOW) },
      { id: 'k-inactive-expired', isActive: 0, updatedAt: DATE },
      { id: 'k-active-live', isActive: 1, updatedAt: DATE }
    ])
    expect(infoLines()).toEqual(['[Database] Deactivated 1 expired api keys'])
  })

  test('a closed DB: each logs its error line and resolves 0', async () => {
    const sqlite = new Database(':memory:')
    const db: Db = createDb(sqlite)
    sqlite.close()
    expect(await cleanupExpiredSessions(db, NOW)).toBe(0)
    expect(await deactivateExpiredApiKeys(db, NOW)).toBe(0)
    const lines = logs.error.mock.calls.map((call) => String(call[1]))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toStartWith('[Database] Error cleaning up expired sessions: ')
    expect(lines[1]).toStartWith('[Database] Error deactivating expired api keys: ')
  })
})

describe('runStartupCleanup', () => {
  test("runs every step in legacy's order", async () => {
    const { db, sqlite, ids } = await fixture()
    const lines: string[] = []
    logs.warn.mockImplementation((...args: unknown[]) => void lines.push(String(args[1])))
    logs.info.mockImplementation((...args: unknown[]) => void lines.push(String(args[1])))
    sqlite.run('PRAGMA foreign_keys = OFF')
    sqlite.run("INSERT INTO collectionBooks (id, bookId, collectionId, createdAt) VALUES ('cb-orphan', 'no-such-book', ?, ?)", [ids.collection, DATE])
    sqlite.run('PRAGMA foreign_keys = ON')
    sqlite.run("INSERT INTO series (id, name, libraryId, createdAt, updatedAt) VALUES ('series-empty', 'Empty Series', ?, ?, ?)", [ids.library, DATE, DATE])
    sqlite.run("INSERT INTO playlistMediaItems (id, mediaItemId, mediaItemType, playlistId, createdAt) VALUES ('pmi-orphan', 'no-such-item', 'book', ?, ?)", [ids.playlist, DATE])
    sqlite.run("INSERT INTO libraryItems (id, mediaId, mediaType, libraryId, createdAt, updatedAt) VALUES ('li-orphan', 'no-such-media', 'book', ?, ?, ?)", [ids.library, DATE, DATE])
    sqlite.run("INSERT INTO books (id, title, createdAt, updatedAt) VALUES ('book-orphan', 'Orphan Book', ?, ?)", [DATE, DATE])
    sqlite.run("INSERT INTO podcasts (id, title, createdAt, updatedAt) VALUES ('pod-orphan', 'Orphan Pod', ?, ?)", [DATE, DATE])
    sqlite.run("INSERT INTO mediaProgresses (id, mediaItemId, mediaItemType, userId, createdAt, updatedAt) VALUES ('mp-1', 'item-dup', 'book', ?, ?, ?), ('mp-2', 'item-dup', 'book', ?, ?, ?)", [ids.user, DATE, PAST, ids.user, DATE, DATE])
    sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, userId, createdAt, updatedAt) VALUES ('s-expired', 'rt', ?, ?, ?, ?)", [PAST, ids.user, DATE, DATE])
    sqlite.run("INSERT INTO apiKeys (id, name, isActive, expiresAt, userId, createdAt, updatedAt) VALUES ('k-expired', 'k', 1, ?, ?, ?, ?)", [PAST, ids.user, DATE, DATE])
    await runStartupCleanup(db, NOW)
    expect(lines).toEqual([
      'Found podcast "Orphan Pod" with no libraryItem - removing it',
      'Found book "Orphan Book" with no libraryItem - removing it',
      'Found libraryItem "li-orphan" with no media - removing it',
      'Found playlistMediaItem with no book or podcastEpisode - removing it',
      'Found collectionBook with no book - removing it',
      'Found series "Empty Series" with no books - removing it',
      'Found duplicate mediaProgress for mediaItem "item-dup" - removing it',
      '[Database] Cleaned up 1 expired sessions',
      '[Database] Deactivated 1 expired api keys'
    ])
  })
})
