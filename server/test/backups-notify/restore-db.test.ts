import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restoreDbFrom } from '../../src/backups-notify/restore-db'
import { SchemaVersionError } from '../../src/db/schema-version'
import { FIXTURE_DB } from '../auth/helpers'
import { damageIndex } from '../helpers/damage-db'
import { dumpDb } from '../helpers/dump-db'

const VERSION = '2.39.0'
const DATE = '2026-12-23 10:00:00.000 +00:00'

let dir: string
let live: Database
let backupPath: string
const warn = () => spyOn(console, 'warn').mockImplementation(() => {})
let warned: ReturnType<typeof warn>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-restore-'))
  backupPath = join(dir, 'backup.sqlite')
  copyFileSync(FIXTURE_DB, join(dir, 'live.sqlite'))
  copyFileSync(FIXTURE_DB, backupPath)
  live = new Database(join(dir, 'live.sqlite'))
  live.run('PRAGMA foreign_keys = ON')
  warned = warn()
})
afterEach(() => {
  live.close()
  warned.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

/** Changes the backup with foreign keys and triggers as a plain SQLite client has them. */
function inBackup(change: (db: Database) => void) {
  const db = new Database(backupPath)
  try {
    change(db)
  } finally {
    db.close()
  }
}

function backupDump() {
  const db = new Database(backupPath, { readonly: true })
  try {
    return dumpDb(db)
  } finally {
    db.close()
  }
}

/** `dump` with both `migrationsMeta` rows at this server's version. */
const stamped = (dump: ReturnType<typeof dumpDb>) => ({ ...dump, migrationsMeta: (dump.migrationsMeta as { key: string; value: string }[]).map((r) => (['version', 'maxVersion'].includes(r.key) ? { ...r, value: VERSION } : r)) })

/** The connection is as before: foreign keys on, nothing attached, no transaction open. */
function expectCleanConnection() {
  expect(live.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
  expect(live.query<{ name: string }, []>('PRAGMA database_list').all().map((d) => d.name)).not.toContain('restore')
  expect(live.inTransaction).toBe(false)
}

const restore = () => restoreDbFrom(live, backupPath, VERSION)

function expectRefused(error: unknown) {
  const before = dumpDb(live)
  expect(restore).toThrow(error as Error)
  expect(dumpDb(live)).toEqual(before)
  expectCleanConnection()
}

test("every table equals the backup's", () => {
  inBackup((db) => {
    db.run("INSERT INTO users (id, username, createdAt, updatedAt) VALUES ('u-new', 'restored', ?, ?)", [DATE, DATE])
    db.run('DELETE FROM libraryItems WHERE rowid = (SELECT rowid FROM libraryItems ORDER BY rowid LIMIT 1)') // leaves a gap in the rowids
    db.run("UPDATE settings SET value = json_set(value, '$.language', 'xx') WHERE key = 'server-settings'")
    db.run("INSERT INTO mediaProgresses (id, currentTime, userId, createdAt, updatedAt) VALUES ('mp-new', 1.5, 'u-new', ?, ?)", [DATE, DATE])
  })
  live.run("INSERT INTO users (id, username, createdAt, updatedAt) VALUES ('u-live', 'live only', ?, ?)", [DATE, DATE])
  restore()
  expect(dumpDb(live)).toEqual(stamped(backupDump()))
  expectCleanConnection()
  expect(warned).not.toHaveBeenCalled()
})

test('sqlite_sequence and migrationsMeta are copied', () => {
  const create = 'CREATE TABLE seqtest (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)'
  live.run(create)
  for (const v of ['a', 'b', 'c']) live.run('INSERT INTO seqtest (v) VALUES (?)', [v])
  inBackup((db) => {
    db.run(create)
    db.run("INSERT INTO seqtest (id, v) VALUES (4, 'x'), (9, 'y')")
    db.run('DELETE FROM seqtest WHERE id = 9')
    db.run("INSERT INTO migrationsMeta (key, value) VALUES ('extra', 'kept')")
  })
  restore()
  expect(live.query('SELECT name, seq FROM sqlite_sequence').all()).toEqual([{ name: 'seqtest', seq: 9 }])
  expect(live.query("SELECT value FROM migrationsMeta WHERE key = 'extra'").get()).toEqual({ value: 'kept' })
  expect(dumpDb(live)).toEqual(stamped(backupDump()))
})

/** Rebuilds the backup's `table`, without its foreign keys, with its columns in the order `order` gives them. */
function rebuild(db: Database, table: string, order: (columns: string[]) => string[]) {
  const types = new Map(db.query<{ name: string; type: string; pk: number }, []>(`PRAGMA table_info("${table}")`).all().map((c) => [c.name, `"${c.name}" ${c.type}${c.pk ? ' PRIMARY KEY' : ''}`]))
  const columns = order([...types.keys()])
  const list = columns.map((c) => `"${c}"`).join(', ')
  db.run(`CREATE TABLE rebuilt (${columns.map((c) => types.get(c)).join(', ')})`)
  db.run(`INSERT INTO rebuilt (rowid, ${list}) SELECT rowid, ${list} FROM "${table}" ORDER BY rowid`)
  db.run('PRAGMA legacy_alter_table = ON') // the triggers name the dropped table
  db.run(`DROP TABLE "${table}"`)
  db.run(`ALTER TABLE rebuilt RENAME TO "${table}"`)
}

test('column order does not matter', () => {
  inBackup((db) => {
    db.run("UPDATE users SET email = 'mail-' || username")
    rebuild(db, 'users', (columns) => columns.reverse())
  })
  const expected = backupDump().users
  restore()
  expect(dumpDb(live).users).toEqual(expected!)
  expect(live.query("SELECT email FROM users WHERE username = 'admin'").get()).toEqual({ email: 'mail-admin' })
})

test('libraryItems author names come from the backup', () => {
  inBackup((db) => db.run("UPDATE libraryItems SET authorNamesFirstLast = 'sentinel', title = 'sentinel title'"))
  restore()
  expect(live.query('SELECT DISTINCT authorNamesFirstLast, title FROM libraryItems').all()).toEqual([{ authorNamesFirstLast: 'sentinel', title: 'sentinel title' }])
})

test("the backup's own foreign key violations are kept; the checks pass", () => {
  inBackup((db) => {
    db.run('PRAGMA foreign_keys = OFF')
    db.run('DELETE FROM bookAuthors WHERE rowid = (SELECT min(rowid) FROM bookAuthors)') // the bad row's rowid is not its position
    db.run("INSERT INTO bookAuthors (id, bookId, authorId, createdAt) SELECT 'ba-bad', id, 'no-such-author', ? FROM books LIMIT 1", [DATE])
  })
  restore()
  expect(live.query("SELECT authorId FROM bookAuthors WHERE id = 'ba-bad'").get()).toEqual({ authorId: 'no-such-author' })
  expect(dumpDb(live)).toEqual(stamped(backupDump()))
  expectCleanConnection()
})

test('a failing copy rolls back', () => {
  inBackup((db) => rebuild(db, 'users', (columns) => columns.filter((c) => c !== 'createdAt')))
  expectRefused('NOT NULL constraint failed: users.createdAt')
})

test('a copy that adds a foreign key violation rolls back', () => {
  // This table has no foreign key in the backup, so its bad row is no violation there.
  inBackup((db) => {
    rebuild(db, 'bookAuthors', (columns) => columns)
    db.run("UPDATE bookAuthors SET authorId = 'no-such-author' WHERE rowid = 1")
  })
  expectRefused(/^Restore check failed: the copy adds foreign key violations: bookAuthors row 1: no authors$/)
})

test('a violation in a table this server does not have is no reason to refuse', () => {
  inBackup((db) => {
    db.run('PRAGMA foreign_keys = OFF')
    db.run('CREATE TABLE books_backup (id, bookId REFERENCES books (id))')
    db.run("INSERT INTO books_backup VALUES (1, 'no-such-book')")
  })
  restore()
  expect(dumpDb(live)).toEqual(stamped((({ books_backup: _, ...rest }) => rest)(backupDump())))
  expectCleanConnection()
})

test('a damaged backup is refused', () => {
  let page = 0
  inBackup((db) => {
    const { page_size: size } = db.query<{ page_size: number }, []>('PRAGMA page_size').get()!
    page = (db.query<{ rootpage: number }, []>("SELECT rootpage FROM sqlite_master WHERE name = 'books_duration'").get()!.rootpage - 1) * size
  })
  // The index says it has one entry less: every row still reads, so only the check can tell.
  const bytes = readFileSync(backupPath)
  bytes.writeUInt16BE(bytes.readUInt16BE(page + 3) - 1, page + 3)
  writeFileSync(backupPath, bytes)
  expectRefused(/^Restore check failed: /)
})

test('a damaged live database is named only when the backup passed its own checks', () => {
  damageIndex(join(dir, 'live.sqlite'))
  expectRefused(/the live database of this server is damaged, not the backup.* absdatabase\.sqlite-journal, /)
  damageIndex(backupPath)
  expectRefused(/^(?!.*live database)/)
  inBackup((db) => db.run("UPDATE migrationsMeta SET value = '2.30.0' WHERE key = 'version'"))
  expectRefused(/older than the minimum supported 2\.35\.0/)
})

test('older than 2.35.0 refused, live DB untouched', () => {
  inBackup((db) => db.run("UPDATE migrationsMeta SET value = '2.30.0' WHERE key = 'version'"))
  expect(restore).toThrow(SchemaVersionError)
  expectRefused(/older than the minimum supported 2\.35\.0/)
})

test('newer than the server refused', () => {
  inBackup((db) => db.run("UPDATE migrationsMeta SET value = '9.0.0' WHERE key = 'version'"))
  expect(restore).toThrow(SchemaVersionError)
  expectRefused(/newer than this server/)
})

test('an empty database and a file that is none are refused', async () => {
  await Bun.write(backupPath, '')
  expectRefused('The backup database is empty')
  await Bun.write(backupPath, 'x'.repeat(5000))
  expectRefused('file is not a database')
})

test('a backup in WAL mode is restored', () => {
  inBackup((db) => {
    db.run('PRAGMA journal_mode = WAL')
    db.run("UPDATE users SET email = 'wal'")
  })
  restore()
  expect(live.query('SELECT DISTINCT email FROM users').all()).toEqual([{ email: 'wal' }])
  expect(live.query('PRAGMA main.journal_mode').get()).toEqual({ journal_mode: 'delete' })
  expectCleanConnection()
})

test('tables and columns this server does not have are named in a warning', () => {
  inBackup((db) => {
    db.run('CREATE TABLE stray (a)')
    db.run('CREATE TABLE SequelizeMeta (name)') // legacy's list of executed migrations: not worth a warning
    db.run('ALTER TABLE users ADD COLUMN stray')
  })
  restore()
  expect(warned.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Not restored, unknown to this server: stray, users.stray'])
})
