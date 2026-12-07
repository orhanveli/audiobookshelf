import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loginActors } from '../src/run'
import { rewriteBuildRoots, startServers, type ServerHandle } from '../src/servers'

describe('rewriteBuildRoots', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'abs-rewrite-test-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function run(setup: (db: Database) => void, replacements: Record<string, string>, read: (db: Database) => void) {
    const file = path.join(dir, `${crypto.randomUUID()}.sqlite`)
    const db = new Database(file)
    setup(db)
    db.close()
    rewriteBuildRoots(file, replacements)
    const r = new Database(file, { readonly: true })
    try {
      read(r)
    } finally {
      r.close()
    }
  }

  test('rewrites every root in every text column of every table', () => {
    run(
      (db) => {
        db.run('CREATE TABLE a (id TEXT, p VARCHAR(255), j JSON, n INTEGER)')
        db.run('CREATE TABLE b (v TEXT)')
        db.run('INSERT INTO a VALUES (?, ?, ?, ?)', ['x', '/old/m/book.m4b', '[{"path":"/old/m/a.mp3","cfg":"/old/c/x"}]', 5])
        db.run('INSERT INTO b VALUES (?)', ['/old/c'])
      },
      { '/old/m': '/new/media', '/old/c': '/new/config' },
      (r) => {
        expect(r.query('SELECT * FROM a').get()).toEqual({ id: 'x', p: '/new/media/book.m4b', j: '[{"path":"/new/media/a.mp3","cfg":"/new/config/x"}]', n: 5 })
        expect(r.query('SELECT v FROM b').get()).toEqual({ v: '/new/config' })
      }
    )
  })

  test('`_` and `%` in a root are literal, and matching is case-sensitive (LIKE would rewrite both lookalikes)', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (v TEXT)')
        for (const v of ['/old_m/a', '/oldXm/a', '/OLD_M/a', '/old%m/a']) db.run('INSERT INTO t VALUES (?)', [v])
      },
      { '/old_m': '/new', '/old%m': '/pct' },
      (r) => {
        expect(r.query('SELECT v FROM t ORDER BY rowid').all()).toEqual([{ v: '/new/a' }, { v: '/oldXm/a' }, { v: '/OLD_M/a' }, { v: '/pct/a' }])
      }
    )
  })

  test('typeof guard: integer and blob values that contain a root are not coerced to text', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (n INTEGER, b BLOB)')
        db.run('INSERT INTO t VALUES (?, ?)', [12345, new TextEncoder().encode('xx234xx')])
      },
      { '234': 'X' },
      (r) => {
        expect(r.query('SELECT typeof(n) AS tn, n, typeof(b) AS tb FROM t').get()).toEqual({ tn: 'integer', n: 12345, tb: 'blob' })
      }
    )
  })

  test('a root that is a prefix of another does not clip it, and new paths containing an old root are not rewritten twice', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (v TEXT)')
        for (const v of ['/r/media/y', '/r/media2/x', '/r/media/y /r/media2/x']) db.run('INSERT INTO t VALUES (?)', [v])
      },
      // '/r/media' -> a path that itself contains the other old root '/r/media2'
      { '/r/media': '/r/media2/new', '/r/media2': '/z' },
      (r) => {
        expect(r.query('SELECT v FROM t ORDER BY rowid').all()).toEqual([{ v: '/r/media2/new/y' }, { v: '/z/x' }, { v: '/r/media2/new/y /z/x' }])
      }
    )
  })

  test('rewrites only at a path boundary: /x/media does not match /x/media-x, /x/media2 or /x/media.bak', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (v TEXT)')
        for (const v of ['/x/media', '/x/media/a', '["/x/media"]', '/x/media-x/a', '/x/media2', '/x/media.bak', '/x/media-x /x/media/b']) db.run('INSERT INTO t VALUES (?)', [v])
      },
      { '/x/media': '/new' },
      (r) => {
        expect(r.query('SELECT v FROM t ORDER BY rowid').all()).toEqual([{ v: '/new' }, { v: '/new/a' }, { v: '["/new"]' }, { v: '/x/media-x/a' }, { v: '/x/media2' }, { v: '/x/media.bak' }, { v: '/x/media-x /new/b' }])
      }
    )
  })

  test('a root that prefixes a sibling root rewrites each at its own boundary', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (v TEXT)')
        db.run('INSERT INTO t VALUES (?)', ['/x/config2/a /x/config/b'])
      },
      { '/x/config': '/new/c', '/x/config2': '/new/c2' },
      (r) => {
        expect(r.query('SELECT v FROM t').get()).toEqual({ v: '/new/c2/a /new/c/b' })
      }
    )
  })
})

// Legacy-only smoke (Rulings R3). Skipped when legacy isn't built or FFMPEG_PATH/FFPROBE_PATH aren't set.
const legacyBuilt = existsSync(path.resolve(import.meta.dir, '../../legacy/dist-server/index.js')) && !!process.env.FFMPEG_PATH && !!process.env.FFPROBE_PATH
describe.skipIf(!legacyBuilt)('startServers legacy-only smoke', () => {
  let s: { legacy: ServerHandle; stop(): Promise<void> } | undefined
  beforeAll(async () => {
    s = await startServers({ area: 'smoke', only: 'legacy' })
  }, 90_000)
  afterAll(async () => {
    await s?.stop()
  })

  test('starts on a rewritten fixture copy and every actor can log in', async () => {
    const tokens = await loginActors(s!.legacy)
    expect(Object.keys(tokens).sort()).toEqual(['admin', 'apikey', 'guest', 'restricted', 'root', 'user'])
    const res = await fetch(`${s!.legacy.baseUrl}/api/libraries`, { headers: { authorization: `Bearer ${tokens.root}` } })
    const body = (await res.json()) as { libraries: { folders: { fullPath: string }[] }[] }
    expect(body.libraries.length).toBe(2)
    expect(body.libraries[0]!.folders[0]!.fullPath.startsWith(path.dirname(s!.legacy.configDir))).toBe(false)
    const apikey = await fetch(`${s!.legacy.baseUrl}/api/libraries`, { headers: { authorization: `Bearer ${tokens.apikey}` } })
    expect(apikey.status).toBe(200)
  })

  test('stop is idempotent: repeated and concurrent calls share one shutdown and the temp dir is gone afterwards', async () => {
    const t = await startServers({ area: 'stop', only: 'legacy' })
    const tmpRoot = path.dirname(path.dirname(t.legacy.configDir))
    expect(existsSync(tmpRoot)).toBe(true)
    const [a, b] = [t.stop(), t.stop()]
    expect(b).toBe(a)
    await Promise.all([a, b])
    expect(existsSync(tmpRoot)).toBe(false)
    await t.stop() // after completion: still fine
    await expect(fetch(`${t.legacy.baseUrl}/healthcheck`)).rejects.toThrow()
  }, 90_000)
})
