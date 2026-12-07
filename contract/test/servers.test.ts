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

  test('rewrites every root in every text column, leaves other values alone', () => {
    const file = path.join(dir, 't.sqlite')
    const db = new Database(file)
    db.run('CREATE TABLE a (id TEXT, p VARCHAR(255), j JSON, n INTEGER)')
    db.run('CREATE TABLE b (v TEXT)')
    db.run('INSERT INTO a VALUES (?, ?, ?, ?)', ['x', '/old/m/book.m4b', '[{"path":"/old/m/a.mp3","cfg":"/old/c/x"}]', 5])
    db.run('INSERT INTO b VALUES (?)', ['/old_media_unrelated'])
    db.close()

    rewriteBuildRoots(file, { '/old/m': '/new/media', '/old/c': '/new/config' })

    const r = new Database(file, { readonly: true })
    expect(r.query('SELECT * FROM a').get()).toEqual({ id: 'x', p: '/new/media/book.m4b', j: '[{"path":"/new/media/a.mp3","cfg":"/new/config/x"}]', n: 5 })
    expect(r.query('SELECT v FROM b').get()).toEqual({ v: '/old_media_unrelated' })
    r.close()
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
})
