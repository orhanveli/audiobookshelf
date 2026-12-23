// Spec §5.6 (b), §8.8: a backup of either server restores on the other. The comparison is a full dump of every table (P3-R9 (c)).
import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { loginActors } from '../src/run'
import { startServers, type ServerHandle } from '../src/servers'

const legacyBuilt = existsSync(path.resolve(import.meta.dir, '../../legacy/dist-server/index.js')) && !!process.env.FFMPEG_PATH && !!process.env.FFPROBE_PATH

type Dump = Record<string, Record<string, unknown>[]>

const dbFile = (server: ServerHandle) => path.join(server.configDir, 'absdatabase.sqlite')

function withDb<T>(file: string, use: (db: Database) => T, readonly = true): T {
  const db = new Database(file, readonly ? { readonly } : undefined)
  try {
    return use(db)
  } finally {
    db.close()
  }
}

/** Every row of every table in rowid order, except the query planner's statistics, which each server rebuilds. */
const dump = (server: ServerHandle): Dump =>
  withDb(dbFile(server), (db) => {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_stat%' ORDER BY name").all()
    return Object.fromEntries(tables.map(({ name }) => [name, db.query<Record<string, unknown>, []>(`SELECT * FROM "${name}" ORDER BY rowid`).all()]))
  })

const versions = (d: Dump) => Object.fromEntries(d.migrationsMeta!.map((r) => [r.key, r.value]))
const settingsOf = (d: Dump) => JSON.parse(d.settings!.find((r) => r.key === 'server-settings')!.value as string)

/**
 * Without what the restoring server writes itself: `migrationsMeta`; in the `server-settings` row its own version and the time of
 * that save; and legacy's list of executed migrations, which legacy makes on reconnect and the new server does not have.
 */
function comparable({ migrationsMeta: _, SequelizeMeta: __, ...tables }: Dump) {
  return { ...tables, settings: tables.settings!.map((r) => (r.key === 'server-settings' ? { ...r, updatedAt: null, value: { ...JSON.parse(r.value as string), version: null } } : r)) }
}

describe.skipIf(!legacyBuilt)('backups restore across the servers', () => {
  let servers: Awaited<ReturnType<typeof startServers>> & { legacy: ServerHandle; next: ServerHandle }
  const auth = new Map<ServerHandle, string>()

  beforeAll(async () => {
    servers = await startServers({ area: 'backups-cross' })
    for (const server of [servers.legacy, servers.next]) auth.set(server, `Bearer ${(await loginActors(server, new Set(['admin']))).admin}`)
  }, 120_000)
  afterAll(() => servers?.stop())

  const request = (server: ServerHandle, method: string, url: string, body?: FormData) => fetch(`${server.baseUrl}${url}`, { method, body, headers: { authorization: auth.get(server)! } })

  /** Makes a backup on `from`, changes both databases, restores the backup on `to`; answers the dump of `from` at the backup and of `to` after it. */
  async function cross(from: ServerHandle, to: ServerHandle) {
    // A row only the source has, and an item title that no trigger wrote.
    withDb(dbFile(from), (db) => {
      db.run("INSERT INTO customMetadataProviders (id, name, mediaType, url, createdAt, updatedAt) VALUES (?, ?, 'book', 'http://x', ?, ?)", [`from-${from.name}`, `ü 'quoted'`, '2026-12-23 10:00:00.000 +00:00', '2026-12-23 10:00:00.000 +00:00'])
      db.run('UPDATE libraryItems SET authorNamesFirstLast = ? WHERE rowid = (SELECT min(rowid) FROM libraryItems)', [`set on ${from.name}`])
    }, false)
    const source = dump(from)
    const created = await request(from, 'POST', '/api/backups')
    expect(created.status).toBe(200)
    const { id } = ((await created.json()) as { backups: { id: string }[] }).backups.at(-1)!
    const file = await (await request(from, 'GET', `/api/backups/${id}/download`)).blob()

    withDb(dbFile(to), (db) => db.run('DELETE FROM playlists'), false)
    const form = new FormData()
    form.append('file', file, `from-${from.name}.audiobookshelf`)
    expect((await request(to, 'POST', '/api/backups/upload', form)).status).toBe(200)
    const applied = await request(to, 'GET', `/api/backups/${id}/apply`)
    expect([applied.status, await applied.text()]).toEqual([200, 'OK'])
    return { source, restored: dump(to) }
  }

  async function expectLibraries(server: ServerHandle, source: Dump) {
    const res = await request(server, 'GET', '/api/libraries')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { libraries: { id: string }[] }).libraries.map((l) => l.id).sort()).toEqual(source.libraries!.map((l) => l.id as string).sort())
  }

  test('new backup restores on legacy 2.38', async () => {
    const { source, restored } = await cross(servers.next, servers.legacy)
    expect(source.playlists!.length).toBeGreaterThan(0)
    expect(comparable(restored)).toEqual(comparable(source) as never)
    expect(versions(source)).toEqual({ version: '2.39.0', maxVersion: '2.39.0' })
    // Legacy stamps its own version, and never lowers the maximum.
    expect(versions(restored)).toEqual({ version: '2.38.0', maxVersion: '2.39.0' })
    expect(settingsOf(restored).version).toBe('2.38.0')
    await expectLibraries(servers.legacy, source)
  }, 60_000)

  test('legacy 2.38 backup restores on new', async () => {
    const { source, restored } = await cross(servers.legacy, servers.next)
    expect(comparable(restored)).toEqual(comparable(source) as never)
    expect(versions(restored)).toEqual({ version: '2.39.0', maxVersion: '2.39.0' })
    expect(settingsOf(restored).version).toBe('2.39.0')
    await expectLibraries(servers.next, source)
    expect(readFileSync(servers.next.logFile, 'utf8')).toContain('[BackupManager] Restored the database')
  }, 60_000)
})
