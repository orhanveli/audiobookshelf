import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loginActors } from '../src/run'
import { caseEnv, copyFixture, copyMedia, createRun, exitAfter, rewriteBuildRoots, serverEnv, startServers, type ServerHandle } from '../src/servers'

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

  test('also rewrites JSON-escaped and URL-encoded spellings of a root, and not a root glued to a name or to a preceding path', () => {
    run(
      (db) => {
        db.run('CREATE TABLE t (v TEXT)')
        for (const v of ['{"p":"\\/x\\/media\\/a"}', 'u?p=%2Fx%2Fmedia', '/y/x/media /x/mediaé abc/x/media']) db.run('INSERT INTO t VALUES (?)', [v])
      },
      { '/x/media': '/new' },
      (r) => {
        expect(r.query('SELECT v FROM t ORDER BY rowid').all()).toEqual([{ v: '{"p":"\\/new\\/a"}' }, { v: 'u?p=%2Fnew' }, { v: '/y/x/media /x/mediaé abc/x/media' }])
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

describe('exitAfter', () => {
  test('a rejected stop is logged, then exits 130', async () => {
    const calls: string[] = []
    const err = new Error('boom')
    await exitAfter(() => Promise.reject(err), (code) => calls.push(`exit ${code}`), (...a) => calls.push(`log ${a[0]} ${(a[1] as Error).message}`))
    expect(calls).toEqual(['log contract: stopping servers failed: boom', 'exit 130'])
  })

  test('a resolved stop exits 130 without logging', async () => {
    const calls: string[] = []
    await exitAfter(async () => void calls.push('stop'), (code) => calls.push(`exit ${code}`), () => calls.push('log'))
    expect(calls).toEqual(['stop', 'exit 130'])
  })
})

describe('caseEnv', () => {
  test('a case env is merged under the harness settings', () => {
    expect(caseEnv({ ALLOW_CORS: '1' }, { PORT: '5', NODE_ENV: 'production' })).toEqual({ ALLOW_CORS: '1', PORT: '5', NODE_ENV: 'production' })
    expect(caseEnv(undefined, { PORT: '5' })).toEqual({ PORT: '5' })
  })

  test.each(['PORT', 'HOST', 'CONFIG_PATH', 'METADATA_PATH', 'ROUTER_BASE_PATH', 'NODE_ENV', 'SKIP_BINARIES_CHECK', 'CLIENT_DIST_PATH'])('a case may not set the harness variable %s', (name) => {
    expect(() => caseEnv({ [name]: 'x' }, { PORT: '5' })).toThrow(`case env may not set ${name}`)
  })
})

describe('serverEnv', () => {
  const ambient = { PATH: '/bin', HOME: '/h', TMPDIR: '/t', FFMPEG_PATH: '/f', NUSQLITE3_PATH: '/n', ALLOW_CORS: '1', ALLOW_IFRAME: '1', BACKUP_PATH: '/b', JWT_SECRET_KEY: 's', SQLITE_MMAP_SIZE: '1', NODE_ENV: 'development', SOURCE: 'x', PORT: '1', CONFIG_PATH: '/c' }

  test('ambient behaviour switches never reach a server', () => {
    const env = serverEnv(ambient, { NODE_ENV: 'production' })
    for (const k of ['ALLOW_CORS', 'ALLOW_IFRAME', 'BACKUP_PATH', 'JWT_SECRET_KEY', 'SQLITE_MMAP_SIZE', 'SOURCE', 'PORT', 'CONFIG_PATH']) expect(env[k]).toBeUndefined()
    expect(env.NODE_ENV).toBe('production')
  })

  test('only the allow-list passes, unset ones stay unset, overrides win', () => {
    expect(serverEnv(ambient, {})).toEqual({ PATH: '/bin', HOME: '/h', TMPDIR: '/t', FFMPEG_PATH: '/f', NUSQLITE3_PATH: '/n' })
    expect(serverEnv(ambient, { HOME: '/other' }).HOME).toBe('/other')
  })
})

test.each([{ clientDist: '/client' }, { preload: '/preload.ts' }])('startServers refuses %o for a server that runs from an image', async (own) => {
  const before = process.env.CONTRACT_NEXT_IMAGE
  process.env.CONTRACT_NEXT_IMAGE = 'abs:test'
  try {
    await expect(startServers({ only: 'next', ...own })).rejects.toThrow('need the source tree')
  } finally {
    if (before === undefined) delete process.env.CONTRACT_NEXT_IMAGE
    else process.env.CONTRACT_NEXT_IMAGE = before
  }
})

// The preload needs the source tree.
test.skipIf(!!process.env.CONTRACT_NEXT_IMAGE)('stopServer answers false when the server ends its stop with an error', async () => {
  const run = createRun('exit')
  try {
    const stopped = await Promise.all([undefined, path.join(import.meta.dir, 'fixtures/failing-stop.ts')].map(async (preload, i) => {
      const dir = path.join(run.tmpRoot, String(i))
      copyMedia(path.join(dir, 'media'))
      return run.stopServer(await run.start('next', dir, copyFixture(dir, path.join(dir, 'media')), {}, { preload }))
    }))
    expect(stopped).toEqual([true, false])
  } finally {
    await run.stop()
  }
}, 60_000)

// A restart finds the log of the server before it; an error (a taken port) must not hide behind those lines.
test('a server starts with an empty log', async () => {
  const run = createRun('log')
  try {
    const dir = path.join(run.tmpRoot, 'a')
    copyMedia(path.join(dir, 'media'))
    const dirs = copyFixture(dir, path.join(dir, 'media'))
    writeFileSync(path.join(dir, 'server.log'), 'old line\n'.repeat(5000))
    const server = await run.start('next', dir, dirs)
    expect(readFileSync(server.logFile, 'utf8')).not.toContain('old line')
  } finally {
    await run.stop()
  }
}, 60_000)

test('startServers refuses a fixed port for two servers', async () => {
  await expect(startServers({ port: 1 })).rejects.toThrow('`port` needs `only`')
})

// Legacy-only smoke (Rulings R3). Skipped when legacy isn't built or FFMPEG_PATH/FFPROBE_PATH aren't set.
const legacyBuilt = existsSync(path.resolve(import.meta.dir, '../../legacy/dist-server/index.js')) && !!process.env.FFMPEG_PATH && !!process.env.FFPROBE_PATH
describe.skipIf(!legacyBuilt)('startServers (legacy smoke, stop, order, signals)', () => {
  let s: { legacy: ServerHandle; stop(): Promise<void> } | undefined
  beforeAll(async () => {
    s = await startServers({ area: 'smoke', only: 'legacy' })
  }, 90_000)
  afterAll(async () => {
    await s?.stop()
  })

  test('starts on a rewritten fixture copy and every actor can log in', async () => {
    const tokens = await loginActors(s!.legacy)
    expect(Object.keys(tokens).sort()).toEqual(['admin', 'apikey', 'guest', 'refresh:admin', 'refresh:guest', 'refresh:restricted', 'refresh:root', 'refresh:tagged', 'refresh:user', 'restricted', 'root', 'tagged', 'user'])
    const res = await fetch(`${s!.legacy.baseUrl}/api/libraries`, { headers: { authorization: `Bearer ${tokens.root}` } })
    const body = (await res.json()) as { libraries: { folders: { fullPath: string }[] }[] }
    expect(body.libraries.length).toBe(2)
    expect(body.libraries[0]!.folders[0]!.fullPath.startsWith(path.dirname(s!.legacy.configDir))).toBe(false)
    const apikey = await fetch(`${s!.legacy.baseUrl}/api/libraries`, { headers: { authorization: `Bearer ${tokens.apikey}` } })
    expect(apikey.status).toBe(200)
  })

  test('a case env reaches the server (ALLOW_IFRAME drops the frame-ancestors policy), and a harness variable cannot be set', async () => {
    const plain = await fetch(`${s!.legacy.baseUrl}/ping`)
    expect(plain.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    const t = await startServers({ area: 'env', only: 'legacy', env: { ALLOW_IFRAME: '1' } })
    try {
      expect((await fetch(`${t.legacy.baseUrl}/ping`)).headers.get('content-security-policy')).toBeNull()
    } finally {
      await t.stop()
    }
    await expect(startServers({ area: 'env', only: 'legacy', env: { PORT: '1' } })).rejects.toThrow('case env may not set PORT')
  }, 90_000)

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

  test('both servers are copied and rewritten before either one starts', async () => {
    const steps: string[] = []
    const t = await startServers({ area: 'order', onStep: (step) => steps.push(step) })
    await t.stop()
    expect(steps).toEqual(['prepare:legacy', 'prepare:next', 'spawn:legacy', 'spawn:next'])
  }, 90_000)

  test('onStep gets prepare:<name> with that server\'s dirs, before spawn:<name>', async () => {
    const seen: { step: string; dirs?: { configDir: string; metadataDir: string; mediaDir: string }; db?: boolean }[] = []
    const t = await startServers({ area: 'dirs', only: 'legacy', onStep: (step, dirs) => seen.push({ step, dirs, db: dirs && existsSync(path.join(dirs.configDir, 'absdatabase.sqlite')) }) })
    await t.stop()
    expect(seen.map((s) => s.step)).toEqual(['prepare:legacy', 'spawn:legacy'])
    const { configDir, metadataDir, mediaDir } = t.legacy
    expect(seen[0]).toEqual({ step: 'prepare:legacy', dirs: { configDir, metadataDir, mediaDir }, db: true })
    expect(seen[1]!.dirs).toBeUndefined()
  }, 90_000)

  // Real signals, in a separate process (the handlers call process.exit(130)).
  describe.each([
    ['one SIGINT', 1],
    ['a second SIGINT while stopping', 2]
  ])('%s', (_label, signals) => {
    test('stops the server, removes the temp dir and exits 130', async () => {
      const proc = Bun.spawn(['bun', path.resolve(import.meta.dir, 'fixtures/stop-harness.ts')], { env: process.env, stdout: 'pipe', stderr: 'inherit' })
      const reader = proc.stdout.getReader()
      let out = ''
      while (!out.includes('\n')) {
        const { value, done } = await reader.read()
        if (done) break
        out += new TextDecoder().decode(value)
      }
      const { tmpRoot, pid } = JSON.parse(out) as { tmpRoot: string; pid: number }
      expect(existsSync(tmpRoot)).toBe(true)
      process.kill(pid, 0) // the server is alive
      for (let i = 0; i < signals; i++) proc.kill('SIGINT')
      expect(await proc.exited).toBe(130)
      expect(existsSync(tmpRoot)).toBe(false)
      expect(() => process.kill(pid, 0)).toThrow()
    }, 90_000)
  })
})
