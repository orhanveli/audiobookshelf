import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { openSqlite } from '../../src/db/sqlite'
import { SchemaVersionError, applyBaselineIfEmpty, assertSchemaVersion, stampVersion } from '../../src/db/schema-version'
import { SERVER_VERSION } from '../../src/version'

const fixture = (name: string) => join(import.meta.dir, '../fixtures', name)

let dir: string
const opened: Database[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-sqlite-'))
})
afterEach(() => {
  while (opened.length) opened.pop()!.close()
  rmSync(dir, { recursive: true, force: true })
})

/**
 * Open a copy of a fixture (or an empty file when none is given) through openSqlite.
 * Bun only accepts a custom SQLite path before the first Database exists, so every open passes the same one.
 */
function open(fixtureName?: string, env: Record<string, string | undefined> = {}): Database {
  if (fixtureName) copyFileSync(fixture(fixtureName), join(dir, 'absdatabase.sqlite'))
  const db = openSqlite(loadConfig({ CONFIG_PATH: dir, SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH, ...env }))
  opened.push(db)
  return db
}

const meta = (db: Database) => db.query('SELECT key, value FROM migrationsMeta ORDER BY key').all()
const schema = (db: Database) =>
  db
    .query<{ type: string; name: string; sql: string }, []>(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
    )
    .all()
    .map((r) => ({ ...r, sql: r.sql.replace(/\s+/g, ' ').trim() }))

describe('assertSchemaVersion', () => {
  test('accepts the 2.38 fixture', () => {
    expect(() => assertSchemaVersion(open('db-2.38.sqlite'), SERVER_VERSION)).not.toThrow()
  })

  test('rejects a 2.34 database and names the legacy image', () => {
    const err = catchError(() => assertSchemaVersion(open('db-2.34.sqlite'), SERVER_VERSION))
    expect(err).toBeInstanceOf(SchemaVersionError)
    expect((err as SchemaVersionError).dbVersion).toBe('2.34.0')
    expect((err as SchemaVersionError).message).toContain('ghcr.io/orhanveli/audiobookshelf:2.38.0')
  })

  test('rejects a database newer than the server', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = '2.40.0' WHERE key = 'version'")
    const err = catchError(() => assertSchemaVersion(db, SERVER_VERSION))
    expect(err).toBeInstanceOf(SchemaVersionError)
    expect((err as SchemaVersionError).dbVersion).toBe('2.40.0')
  })

  test('rejects a non-empty database without migrationsMeta', () => {
    const db = open()
    db.run('CREATE TABLE users (id TEXT)')
    const err = catchError(() => assertSchemaVersion(db, SERVER_VERSION))
    expect(err).toBeInstanceOf(SchemaVersionError)
    expect((err as SchemaVersionError).dbVersion).toBeNull()
  })

  test('rejects a migrationsMeta table missing its version rows (legacy treats it as broken)', () => {
    const db = open('db-2.38.sqlite')
    db.run("DELETE FROM migrationsMeta WHERE key = 'maxVersion'")
    expect(() => assertSchemaVersion(db, SERVER_VERSION)).toThrow(SchemaVersionError)
  })

  test('accepts an empty database (baseline is applied afterwards)', () => {
    expect(() => assertSchemaVersion(open(), SERVER_VERSION)).not.toThrow()
  })
})

describe('applyBaselineIfEmpty', () => {
  test('builds the same schema as a fresh legacy 2.38 install, once', () => {
    const db = open()
    expect(applyBaselineIfEmpty(db, SERVER_VERSION)).toBe(true)

    const legacy = new Database(fixture('db-2.38.sqlite'), { readonly: true })
    opened.push(legacy)
    expect(schema(db)).toEqual(schema(legacy))
    expect(meta(db)).toEqual([
      { key: 'maxVersion', value: SERVER_VERSION },
      { key: 'version', value: SERVER_VERSION }
    ])

    expect(applyBaselineIfEmpty(db, SERVER_VERSION)).toBe(false)
  })

  test('leaves an existing database untouched', () => {
    const db = open('db-2.38.sqlite')
    expect(applyBaselineIfEmpty(db, SERVER_VERSION)).toBe(false)
    expect(meta(db)).toEqual([
      { key: 'maxVersion', value: '2.38.0' },
      { key: 'version', value: '2.38.0' }
    ])
  })

  test('rolls back the whole baseline when stamping the version rows fails', () => {
    const db = open()
    // Same Database, but the final INSERT throws: every table created before it must be rolled back.
    const failing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'run') {
          return (sql: string, ...rest: unknown[]) => {
            if (sql.startsWith('INSERT INTO migrationsMeta')) throw new Error('boom')
            return (target.run as (...a: unknown[]) => unknown)(sql, ...rest)
          }
        }
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    expect(() => applyBaselineIfEmpty(failing, SERVER_VERSION)).toThrow('boom')
    expect(db.query("SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get()).toEqual({ n: 0 })
  })
})

describe('stampVersion', () => {
  test('moves version and maxVersion up like legacy MigrationManager', () => {
    const db = open('db-2.38.sqlite')
    stampVersion(db, SERVER_VERSION)
    expect(meta(db)).toEqual([
      { key: 'maxVersion', value: '2.39.0' },
      { key: 'version', value: '2.39.0' }
    ])
  })

  test('keeps a higher maxVersion (legacy only raises it) and is idempotent', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = '2.41.0' WHERE key = 'maxVersion'")
    stampVersion(db, SERVER_VERSION)
    stampVersion(db, SERVER_VERSION)
    expect(meta(db)).toEqual([
      { key: 'maxVersion', value: '2.41.0' },
      { key: 'version', value: '2.39.0' }
    ])
  })
})

describe('stampVersion with a prefixed or unparsable maxVersion', () => {
  test('compares maxVersion raw, like legacy: a prerelease maxVersion is older than the server and gets raised', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = 'v2.39.0-beta.1' WHERE key = 'maxVersion'")
    stampVersion(db, SERVER_VERSION)
    expect(meta(db)).toEqual([
      { key: 'maxVersion', value: '2.39.0' },
      { key: 'version', value: '2.39.0' }
    ])
  })

  test('a prerelease version is older than the server, so it is rewritten (legacy semver.compare is not 0)', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = '2.39.0-beta.1' WHERE key = 'version'")
    stampVersion(db, SERVER_VERSION)
    expect(db.query("SELECT value FROM migrationsMeta WHERE key = 'version'").get()).toEqual({ value: '2.39.0' })
  })

  test('an unparsable version is a SchemaVersionError', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = 'not-a-version' WHERE key = 'version'")
    expect(() => stampVersion(db, SERVER_VERSION)).toThrow(SchemaVersionError)
  })

  test('an unparsable maxVersion is a SchemaVersionError (legacy semver throws on it)', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = 'not-a-version' WHERE key = 'maxVersion'")
    expect(() => stampVersion(db, SERVER_VERSION)).toThrow(SchemaVersionError)
  })

  test('a v-prefixed version equal to the server version is not rewritten (legacy semver.compare is 0)', () => {
    const db = open('db-2.38.sqlite')
    db.run("UPDATE migrationsMeta SET value = 'v2.39.0' WHERE key = 'version'")
    stampVersion(db, SERVER_VERSION)
    expect(db.query("SELECT value FROM migrationsMeta WHERE key = 'version'").get()).toEqual({ value: 'v2.39.0' })
  })
})

describe('openSqlite', () => {
  test('creates the config directory and enables foreign keys', () => {
    const nested = join(dir, 'a', 'b')
    const db = openSqlite(loadConfig({ CONFIG_PATH: nested }))
    opened.push(db)
    expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
  })

  test("a write waits for another connection's read lock instead of failing at once", async () => {
    const db = open('db-2.38.sqlite')
    // Another process holds the lock for 200 ms: within this one the waiting write would block the release.
    const hold = `const db = new (require('bun:sqlite').Database)(process.argv[1], { readonly: true })
      db.run('BEGIN'); db.query('SELECT count(*) FROM settings').get(); console.log('locked'); await Bun.sleep(200); db.run('COMMIT')`
    const child = Bun.spawn([process.execPath, '-e', hold, join(dir, 'absdatabase.sqlite')], { stdout: 'pipe' })
    await child.stdout.getReader().read()
    db.run('UPDATE settings SET updatedAt = updatedAt')
    expect(await child.exited).toBe(0)
    expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 1000 })
  })

  test('applies allow-listed pragmas', () => {
    const db = open(undefined, { SQLITE_CACHE_SIZE: '-4096', SQLITE_TEMP_STORE: '2' })
    expect(db.query('PRAGMA cache_size').get()).toEqual({ cache_size: -4096 })
    expect(db.query('PRAGMA temp_store').get()).toEqual({ temp_store: 2 })
  })

  test('logs and continues when a pragma value is rejected', () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => void logged.push(args)
    try {
      const db = open(undefined, { SQLITE_TEMP_STORE: '1; DROP TABLE users' })
      expect(db.query('PRAGMA temp_store').get()).toEqual({ temp_store: 0 })
    } finally {
      console.error = original
    }
    expect(String(logged[0]?.[1])).toContain('temp_store')
  })
})

describe('nunicode extension', () => {
  const env = { NUSQLITE3_PATH: process.env.NUSQLITE3_PATH }

  test.skipIf(!process.env.NUSQLITE3_PATH)('unaccent folds Turkish characters', () => {
    const db = open(undefined, env)
    expect(db.query("select unaccent('Öğretmen Duyşen') as v").get()).toEqual({ v: 'Ogretmen Duysen' })
  })

  test.skipIf(!process.env.NUSQLITE3_PATH)('lower handles Unicode', () => {
    const db = open(undefined, env)
    expect(db.query("select lower('ÖĞRETMEN') as v").get()).toEqual({ v: 'öğretmen' })
  })
})

function catchError(fn: () => void): unknown {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error('expected function to throw')
}
