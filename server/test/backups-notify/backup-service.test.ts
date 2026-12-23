import { Database } from 'bun:sqlite'
import { expect, spyOn, test } from 'bun:test'
import { ZipArchive } from 'archiver'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import type { BackupJSON } from '../../src/backups-notify/backup'
import { BackupService } from '../../src/backups-notify/backup-service'
import { snapshotDb } from '../../src/backups-notify/db-snapshot'
import StreamZip from '../../src/lib/node-stream-zip.cjs'
import type { UploadedFile } from '../../src/lib/http-types'
import { sanitizeFilename } from '../../src/lib/upload-path'
import type { PortContext } from '../../src/ports/context'
import { FIXTURE_DB, logs, makeApp, useTempDir } from '../auth/helpers'
import { writeBackupZip, zip64WithBadDirectory } from '../helpers/backup-zip'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const NOW = new Date(2026, 0, 2, 3, 4, 5)
const ID = '2026-01-02T0304'
const FILE = `${ID}.audiobookshelf`
const details = (id: string, createdAt = 1000, key = 'sqlite') => `${id}\n${key}\n${createdAt}\n2.38.0`

async function setup(opts: { now?: () => Date; env?: Record<string, string>; dbPath?: string } = {}) {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ ports, env: opts.env })
  const { configPath, metadataPath } = deps.config
  const backupDir = join(metadataPath, 'backups')
  if (!opts.env?.BACKUP_PATH) deps.settings.serverSettings.backupPath = backupDir
  const config = { ...deps.config, dbPath: opts.dbPath ?? deps.config.dbPath }
  const service = new BackupService({ ...deps, config, ports: () => ports, deps: () => deps } as unknown as PortContext, { now: opts.now ?? (() => NOW) })
  mkdirSync(join(metadataPath, 'items/li1'), { recursive: true })
  writeFileSync(join(metadataPath, 'items/li1/metadata.json'), '{"title":"T"}')
  mkdirSync(join(metadataPath, 'authors'), { recursive: true })
  writeFileSync(join(metadataPath, 'authors/a1.jpg'), 'jpg')
  return {
    deps,
    service,
    configPath,
    metadataPath,
    backupDir,
    list: () => service.list() as BackupJSON[],
    ids: () => (service.list() as BackupJSON[]).map((b) => b.id),
    notified: () => calls.filter((c) => c.port === 'notifications').map((c) => [c.method, ...c.args]),
    /** What a failed or finished run may not leave behind. */
    snapshots: () => readdirSync(configPath).filter((f) => f.startsWith('absdatabase.') && f !== 'absdatabase.sqlite')
  }
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await Bun.sleep(1)
  }
}

const errorLines = () => logs.error.mock.calls.map((c) => c[1])

/** Every row of every table, in rowid order. */
function dump(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    return Object.fromEntries(tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}" ORDER BY rowid`).all()]))
  } finally {
    db.close()
  }
}

test('start creates the folder and loads backups', async () => {
  const { service, backupDir, list } = await setup()
  expect(existsSync(backupDir)).toBe(false)
  await service.start()
  expect(existsSync(backupDir)).toBe(true)
  expect(list()).toEqual([])

  const file = (name: string) => join(backupDir, `${name}.audiobookshelf`)
  await writeBackupZip(file('a'), { 'absdatabase.sqlite': 'db', details: details('a') })
  await writeBackupZip(file('b'), { 'absdatabase.sqlite': 'db', details: details('b') })
  await writeBackupZip(file('c-same-id'), { details: details('a') })
  await writeBackupZip(file('no-details'), { 'absdatabase.sqlite': 'db' })
  await writeBackupZip(file('big-details'), { details: 'x'.repeat(2 * 1024 * 1024) })
  await writeBackupZip(file('truncated'), { details: details('t') })
  truncateSync(file('truncated'), 60)
  writeFileSync(join(backupDir, 'other.zip'), 'not looked at')
  await service.start()

  expect(list().map((b) => [b.id, b.fullPath, b.fileSize])).toEqual(['a', 'b'].map((id) => [id, file(id), readFileSync(file(id)).length]))
  expect(errorLines().sort()).toEqual([
    `[BackupManager] Backup "${file('big-details')}" details entry too large (2097152 bytes) - skipping`,
    `[BackupManager] Backup "${file('no-details')}" missing details entry - skipping`,
    `[BackupManager] Failed to unzip backup "${file('truncated')}"`
  ])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Backup already loaded with id a - ignoring'])
  expect(logs.info.mock.calls.map((c) => c[1])).toContain('[BackupManager] 2 Backups Found')
})

test('load lists old unsupported backups with their log line', async () => {
  const { service, backupDir, ids } = await setup()
  mkdirSync(backupDir, { recursive: true })
  await writeBackupZip(join(backupDir, 'pre-sqlite.audiobookshelf'), { details: details('p', 1000, '1') })
  await writeBackupZip(join(backupDir, 'v1.audiobookshelf'), { details: 'v\n1\n1000' })
  await service.start()
  expect(ids().sort()).toEqual(['p', 'v'])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Old unsupported backup was found "pre-sqlite.audiobookshelf" (pre sqlite migration)'])
  expect(errorLines()).toEqual(['[BackupManager] Old unsupported backup was found "v1.audiobookshelf"'])
})

test('start fails when the folder cannot be made', async () => {
  const { service, deps, configPath } = await setup()
  writeFileSync(join(configPath, 'file'), '')
  const path = join(configPath, 'file/backups')
  deps.settings.serverSettings.backupPath = path
  await expect(service.start()).rejects.toThrow(`[BackupManager] Failed to ensure backup directory at "${path}"`)
  expect(errorLines()[0]).toStartWith(`[BackupManager] Failed to ensure backup directory at "${path}": `)
})

test('create writes a legacy-shaped zip', async () => {
  const { service, configPath, backupDir, list, notified, snapshots } = await setup()
  await service.start()
  const result = await service.create()
  expect(result).toEqual({ ok: true, value: service.list() })
  const [backup] = list()
  expect(backup).toMatchObject({ id: ID, key: 'sqlite', fullPath: join(backupDir, FILE), createdAt: NOW.getTime(), fileSize: readFileSync(join(backupDir, FILE)).length })
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(snapshots()).toEqual([])
  expect(notified()).toEqual([['onBackupCompleted', backup, 1, false]])

  const zip = new StreamZip.async({ file: backup!.fullPath })
  const extracted = join(configPath, 'extracted.sqlite')
  try {
    const files = Object.entries(await zip.entries()).filter(([, e]) => !e.isDirectory)
    expect(files.map(([name]) => name).sort()).toEqual(['absdatabase.sqlite', 'details', 'metadata-authors/a1.jpg', 'metadata-items/li1/metadata.json'])
    expect((await zip.entryData('details')).toString()).toBe([ID, 'sqlite', NOW.getTime(), backup!.serverVersion].join('\n'))
    expect((await zip.entryData('metadata-items/li1/metadata.json')).toString()).toBe('{"title":"T"}')
    await zip.extract('absdatabase.sqlite', extracted)
  } finally {
    await zip.close()
  }
  expect(dump(extracted)).toEqual(dump(join(configPath, 'absdatabase.sqlite')))

  // The new file is found again by a restart.
  const before = service.list()
  await service.start()
  expect(service.list()).toEqual(before)
})

test('the metadata folders may be missing or empty', async () => {
  const { service, metadataPath, ids } = await setup()
  rmSync(join(metadataPath, 'items'), { recursive: true })
  rmSync(join(metadataPath, 'authors'), { recursive: true })
  await service.start()
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual([ID])
})

test('create twice in one minute keeps one entry, also when both run at once', async () => {
  const { service, backupDir, ids, notified, snapshots } = await setup()
  await service.start()
  expect(await service.runBackup()).toBe(true)
  expect(await Promise.all([service.runBackup(), service.runBackup()])).toEqual([true, true])
  expect(ids()).toEqual([ID])
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(snapshots()).toEqual([])
  expect(notified().map(([, , count]) => count)).toEqual([1, 1, 1])
  const zip = new StreamZip.async({ file: join(backupDir, FILE) })
  expect(Object.keys(await zip.entries())).toContain('absdatabase.sqlite')
  await zip.close()
})

test('backupsToKeep removes the oldest', async () => {
  const { service, deps, backupDir, ids, notified } = await setup()
  deps.settings.serverSettings.backupsToKeep = 1
  mkdirSync(backupDir, { recursive: true })
  await writeBackupZip(join(backupDir, 'old.audiobookshelf'), { details: details('old') })
  await service.start()
  expect(ids()).toEqual(['old'])
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual([ID])
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(notified()).toEqual([['onBackupCompleted', service.list()[0], 1, true]])
})

/** A backup already in the folder under the id the next run gets: a failing run must leave it alone. */
async function withExisting(s: Awaited<ReturnType<typeof setup>>) {
  mkdirSync(s.backupDir, { recursive: true })
  const path = join(s.backupDir, FILE)
  await writeBackupZip(path, { 'absdatabase.sqlite': 'db', details: details(ID) })
  await s.service.start()
  const bytes = readFileSync(path)
  const listed = s.service.list()
  return () => {
    expect(readdirSync(s.backupDir)).toEqual([FILE])
    expect(readFileSync(path).equals(bytes)).toBe(true)
    expect(s.service.list()).toEqual(listed)
    expect(s.snapshots()).toEqual([])
  }
}

test('maxBackupSize aborts: no partial file, an existing backup untouched', async () => {
  const s = await setup()
  s.deps.settings.serverSettings.maxBackupSize = 0.001 // GB
  writeFileSync(join(s.metadataPath, 'items/li1/big.bin'), Buffer.alloc(2_000_000, 1))
  await s.service.start()
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(readdirSync(s.backupDir)).toEqual([])
  expect(s.service.list()).toEqual([])
  expect(s.notified()).toEqual([['onBackupFailed', 'Backup too large']])
  expect(errorLines()[0]).toStartWith('[BackupManager] Archiver is too large - aborting to prevent endless loop, Bytes Processed: ')

  const unchanged = await withExisting(s)
  expect(await s.service.runBackup()).toBe(false)
  unchanged()
})

test('a create that fails while zipping leaves no partial file, an existing backup untouched, and the next one works', async () => {
  const s = await setup()
  const unchanged = await withExisting(s)
  // A named pipe is an entry archiver refuses, for root too.
  const pipe = join(s.metadataPath, 'items/li1/pipe')
  expect(Bun.spawnSync(['mkfifo', pipe]).exitCode).toBe(0)
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(s.notified()).toEqual([['onBackupFailed', expect.any(String)]])
  rmSync(pipe)
  unchanged()
  expect(await s.service.runBackup()).toBe(true)
})

test('snapshot failure → onBackupFailed(message)', async () => {
  const s = await setup({ dbPath: join(import.meta.dir, 'backup-service.test.ts') })
  const unchanged = await withExisting(s)
  expect(await s.service.create()).toEqual({ ok: false, status: 500 })
  expect(s.notified()).toEqual([['onBackupFailed', 'file is not a database']])
  expect(errorLines()).toEqual(['[BackupManager] Failed to backup sqlite db'])
  unchanged()
})

test('a failing notification does not fail the backup', async () => {
  const s = await setup()
  await s.service.start()
  spyOn((s.service as unknown as { ctx: PortContext }).ctx.ports().notifications, 'onBackupCompleted').mockRejectedValue(new Error('no settings'))
  expect(await s.service.runBackup()).toBe(true)
  await Bun.sleep(5)
  expect(errorLines()).toEqual(['[BackupManager] Failed to send backup notification'])
})

test('stop answers waiting create() calls with 500, leaves the running backup alone and starts no queued one', async () => {
  const { service, backupDir, notified, snapshots } = await setup()
  await service.start()
  const running = service.runBackup()
  const answers = Promise.all([service.create(), service.create()])
  await until(() => snapshots().length === 1)
  await service.stop()
  expect(await answers).toEqual([
    { ok: false, status: 500 },
    { ok: false, status: 500 }
  ])
  expect(await service.create()).toEqual({ ok: false, status: 500 })
  expect(await running).toBe(true)
  expect(readdirSync(backupDir)).toEqual([FILE])
  expect(notified()).toHaveLength(1)
  // Started again, it works again.
  await service.start()
  expect(await service.create()).toMatchObject({ ok: true })
})

test('remove deletes file and entry; an already deleted file still drops the entry; an unknown id does nothing', async () => {
  const { service, backupDir, ids } = await setup()
  mkdirSync(backupDir, { recursive: true })
  for (const id of ['a', 'b', 'c']) await writeBackupZip(join(backupDir, `${id}.audiobookshelf`), { details: details(id) })
  await service.start()
  await service.remove('a')
  expect(readdirSync(backupDir).sort()).toEqual(['b.audiobookshelf', 'c.audiobookshelf'])
  rmSync(join(backupDir, 'b.audiobookshelf'))
  await service.remove('b')
  await service.remove('nope')
  expect(ids()).toEqual(['c'])
  expect(errorLines()).toEqual([])
})

test('filePath answers fullPath or null; backupPath and backupPathEnvSet mirror the setting and BACKUP_PATH', async () => {
  const { service, backupDir } = await setup()
  await service.start()
  await service.runBackup()
  expect(service.filePath(ID)).toBe(join(backupDir, FILE))
  expect(service.filePath('nope')).toBeNull()
  expect([service.backupPath(), service.backupPathEnvSet()]).toEqual([backupDir, false])
  const env = await setup({ env: { BACKUP_PATH: '/env/backups' } })
  expect([env.service.backupPath(), env.service.backupPathEnvSet()]).toEqual(['/env/backups', true])
})

test('updatePath reloads from the new folder', async () => {
  const { service, deps, backupDir, configPath, ids } = await setup()
  const other = join(configPath, 'other')
  for (const [dir, id] of [[backupDir, 'a'], [other, 'b']] as const) {
    mkdirSync(dir, { recursive: true })
    await writeBackupZip(join(dir, `${id}.audiobookshelf`), { details: details(id) })
  }
  await service.start()
  expect(ids()).toEqual(['a'])
  // The route saves the setting first.
  deps.settings.serverSettings.backupPath = other
  await service.updatePath(other)
  expect(ids()).toEqual(['b'])
  expect(logs.info.mock.calls.map((c) => c[1])).toContain(`[BackupManager] Reloading backups with backup path "${other}"`)
})

test('snapshotDb: overwrites a leftover file, times out with legacy\'s message and leaves nothing', async () => {
  const { configPath } = await setup()
  const out = join(configPath, 'absdatabase.x.sqlite')
  writeFileSync(out, 'leftover')
  expect(await snapshotDb(FIXTURE_DB, out)).toBe(out)
  expect(dump(out)).toEqual(dump(FIXTURE_DB))
  expect(errorLines()).toEqual([])
  // Large enough that the worker is inside SQLite when the limit passes: its file may appear only after that.
  const big = join(configPath, 'big.sqlite')
  const db = new Database(big, { create: true })
  db.run('CREATE TABLE t (b)')
  db.run('INSERT INTO t WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 60000) SELECT hex(randomblob(500)) FROM c')
  db.close()
  // The file goes when the worker has closed, on a slow machine long after the limit: wait for that, not for a time.
  const removals = () => logs.info.mock.calls.filter((c) => c[1] === `[BackupManager] Timed out sqlite backup ended, "${out}" removed`).length
  const limits = [0, 1, 20, 50]
  for (const [i, limit] of limits.entries()) {
    await expect(snapshotDb(big, out, limit)).rejects.toThrow('Backup timed out')
    await until(() => removals() === i + 1, 20_000)
    expect(existsSync(out)).toBe(false)
  }
  await Bun.sleep(100) // and no worker makes it again
  expect(existsSync(out)).toBe(false)
  expect(errorLines()).toEqual(limits.map(() => '[BackupManager] Backup sqlite timed out'))
}, 90_000)

/** A started service and `send`: uploads a zip of `content` (or those raw bytes) as `name`. */
async function uploadSetup() {
  const s = await setup()
  await s.service.start()
  const tempFilePath = join(s.metadataPath, 'tmp-1')
  const send = async (name: string, content: Record<string, string> | Uint8Array, mv?: UploadedFile['mv']) => {
    if (content instanceof Uint8Array) writeFileSync(tempFilePath, content)
    else await writeBackupZip(tempFilePath, content)
    const file: UploadedFile = { name, size: 0, mimetype: '', tempFilePath, mv: mv ?? (async (dest) => renameSync(tempFilePath, dest)) }
    return s.service.upload(file)
  }
  return { ...s, send }
}

/** Every file and folder under `root`. */
const tree = (root: string) => (readdirSync(root, { recursive: true }) as string[]).sort()

/** A zip whose `details` entry unpacks to 5 MB while the directory says 10 bytes (sizes in a data descriptor, so no CRC check). */
async function lyingZip() {
  const archive = new ZipArchive({ zlib: { level: 9 } })
  archive.append('db', { name: 'absdatabase.sqlite' })
  archive.append(Buffer.alloc(5_000_000, 'x'), { name: 'details' })
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()])
  bytes.writeUInt32LE(10, bytes.lastIndexOf('details') - 46 + 24)
  return bytes
}

test('upload adds a valid backup and answers the list', async () => {
  const { backupDir, service, list, send } = await uploadSetup()
  const result = await send('my.audiobookshelf', { 'absdatabase.sqlite': 'db', details: details('u', 5000) })
  expect(result).toEqual({ ok: true, value: service.list() })
  const fullPath = join(backupDir, 'my.audiobookshelf')
  expect(list()).toEqual([expect.objectContaining({ id: 'u', key: 'sqlite', backupDirPath: backupDir, fullPath, filename: 'my.audiobookshelf', createdAt: 5000, serverVersion: '2.38.0', fileSize: readFileSync(fullPath).length })])
  expect(readdirSync(backupDir)).toEqual(['my.audiobookshelf'])
})

test('upload name is sanitised into the backup folder', async () => {
  // `configPath` holds the metadata folder: two levels above the backups.
  const { backupDir, configPath, list, send } = await uploadSetup()
  const name = '../../x.audiobookshelf'
  const before = tree(configPath)
  expect(await send(name, { 'absdatabase.sqlite': 'db', details: details('x') })).toMatchObject({ ok: true })
  const { fullPath } = list()[0]!
  expect(fullPath).toBe(join(backupDir, sanitizeFilename(name) as string))
  expect(dirname(fullPath)).toBe(backupDir)
  expect(tree(configPath)).toEqual([...before, 'metadata/backups/....x.audiobookshelf'].sort())
})

const UNREADABLE = { ok: false as const, status: 400, message: 'Failed to read backup file - backup might not be a valid .zip file' }
const TOO_LARGE = { ok: false as const, status: 400, message: 'Invalid backup file - details entry too large' }
const db = { 'absdatabase.sqlite': 'db' }
const REJECTED: [string, () => Record<string, string> | Uint8Array | Promise<Uint8Array>, { ok: false; status: number; message: string }][] = [
  ['not a zip', () => Buffer.from('not a zip'), UNREADABLE],
  ['an empty file', () => Buffer.alloc(0), UNREADABLE],
  ['a zip64 directory outside the file', zip64WithBadDirectory, UNREADABLE],
  ['a malicious entry', () => ({ ...db, details: details('m'), 'metadata-items/../../escape.txt': 'x' }), UNREADABLE],
  ['no database', () => ({ details: details('n') }), { ok: false, status: 500, message: 'Invalid backup with no absdatabase.sqlite file - might be a backup created on an old Audiobookshelf server.' }],
  ['no details', () => db, { ok: false, status: 400, message: 'Invalid backup file - missing details entry' }],
  ['details over 1 MiB', () => ({ ...db, details: 'x'.repeat(1024 * 1024 + 1) }), TOO_LARGE],
  ['details larger than the directory says', lyingZip, UNREADABLE],
  ['no server version', () => ({ ...db, details: 'v\n1\n1000' }), { ok: false, status: 500, message: 'Invalid backup. Might be a backup created before version 2.0.0.' }]
]

test.each(REJECTED)('upload rejects %s: an existing backup of that name keeps its bytes and list entry', async (_what, content, answer) => {
  const { service, backupDir, configPath, send } = await uploadSetup()
  const existing = join(backupDir, 'a.audiobookshelf')
  await writeBackupZip(existing, { ...db, details: details('a') })
  await service.start()
  const [bytes, listed] = [readFileSync(existing), service.list()]
  for (const name of ['a.audiobookshelf', 'new.audiobookshelf']) expect(await send(name, await content())).toEqual(answer)
  expect(readdirSync(backupDir)).toEqual(['a.audiobookshelf'])
  expect(readFileSync(existing).equals(bytes)).toBe(true)
  expect(service.list()).toEqual(listed)
  expect(tree(configPath).filter((f) => f.includes('escape'))).toEqual([])
})

test('upload rejects another extension before anything is written', async () => {
  const { backupDir, send } = await uploadSetup()
  expect(await send('x.zip', { ...db, details: details('x') })).toEqual({ ok: false, status: 500, message: 'Invalid backup file' })
  expect(readdirSync(backupDir)).toEqual([])
  expect(errorLines()).toEqual(['[BackupManager] Invalid backup file uploaded "x.zip"'])
})

test('upload that cannot be moved, or whose name sanitises to nothing: 500, no partial file', async () => {
  const { service, backupDir, send } = await uploadSetup()
  const failed = { ok: false as const, status: 500, message: 'Failed to move backup file into backups directory' }
  const zip = { ...db, details: details('x') }
  // A copy across devices that dies half way.
  expect(await send('x.audiobookshelf', zip, async (dest) => (writeFileSync(dest, 'part'), Promise.reject(new Error('disk full'))))).toEqual(failed)
  expect(await send('con.audiobookshelf', zip)).toEqual(failed)
  expect(readdirSync(backupDir)).toEqual([])
  expect(service.list()).toEqual([])
})

test('same id replaces the listed backup', async () => {
  const { backupDir, list, send } = await uploadSetup()
  await send('one.audiobookshelf', { ...db, details: details('a', 1) })
  await send('b.audiobookshelf', { ...db, details: details('b', 2) })
  await send('two.audiobookshelf', { ...db, details: details('a', 3) })
  expect(list().map((b) => [b.id, b.fullPath, b.createdAt])).toEqual([['a', join(backupDir, 'two.audiobookshelf'), 3], ['b', join(backupDir, 'b.audiobookshelf'), 2]])
  expect(logs.warn.mock.calls.map((c) => c[1])).toEqual(['[BackupManager] Backup already exists with id a - overwriting'])
})

test('an upload over the file of another id drops that entry: removing it would delete the new backup', async () => {
  const { ids, send } = await uploadSetup()
  await send('same.audiobookshelf', { ...db, details: details('old') })
  await send('same.audiobookshelf', { ...db, details: details('new') })
  expect(ids()).toEqual(['new'])
})

test('rejected uploads and bad files in the folder leave no open file', async () => {
  const { service, backupDir, send } = await uploadSetup()
  writeFileSync(join(backupDir, 'bad.audiobookshelf'), 'not a zip')
  const open = () => readdirSync('/dev/fd').length
  const before = open()
  for (let i = 0; i < 20; i++) {
    await send('x.audiobookshelf', Buffer.from('not a zip'))
    await service.start()
  }
  expect(open()).toBeLessThan(before + 10)
})

test.each(['load', 'upload'])('%s: a createdAt that is no date falls back to the file time, so backupsToKeep removes the really oldest backup', async (how) => {
  const { service, deps, backupDir, list, ids, send } = await uploadSetup()
  deps.settings.serverSettings.backupsToKeep = 3
  await writeBackupZip(join(backupDir, 'a.audiobookshelf'), { ...db, details: details('a', 3000) })
  await writeBackupZip(join(backupDir, 'c.audiobookshelf'), { ...db, details: details('c', 1000) })
  const bad = { ...db, details: 'b\nsqlite\nsoon\n2.38.0' }
  const setTime = (path: string) => utimesSync(path, 5, 5)
  if (how === 'load') {
    await writeBackupZip(join(backupDir, 'b.audiobookshelf'), bad)
    setTime(join(backupDir, 'b.audiobookshelf'))
    await service.start()
  } else {
    await service.start()
    await send('b.audiobookshelf', bad, async (dest) => (renameSync(join(deps.config.metadataPath, 'tmp-1'), dest), setTime(dest)))
  }
  expect(list().find((b) => b.id === 'b')).toMatchObject({ createdAt: 5000, datePretty: expect.stringContaining('1970') })
  expect(await service.runBackup()).toBe(true)
  expect(ids()).toEqual(['a', 'b', ID])
  expect(existsSync(join(backupDir, 'c.audiobookshelf'))).toBe(false)
})

test('start removes the temporary files an earlier process left, and nothing else', async () => {
  const { service, backupDir } = await setup()
  mkdirSync(backupDir, { recursive: true })
  const uuid = '0b8f1c9e-3a57-4d21-9c44-1f2e3d4c5b6a'
  const ours = [`${FILE}.tmp`, `upload-${uuid}.tmp`]
  const users = [`my-${FILE}.tmp`, 'holiday.audiobookshelf.tmp', `${FILE}.tmp.bak`, 'upload-notes.tmp', `upload-${uuid}.tmp.txt`, `old-upload-${uuid}.tmp`, 'other.tmp']
  for (const name of [...ours, ...users]) writeFileSync(join(backupDir, name), 'x')
  const folder = `upload-${uuid.replace('0', '1')}.tmp`
  mkdirSync(join(backupDir, folder))
  await service.start()
  expect(readdirSync(backupDir).sort()).toEqual([...users, folder].sort())
  const removed = logs.info.mock.calls.map((c) => String(c[1])).filter((line) => line.includes('leftover'))
  expect(removed.sort()).toEqual(ours.map((name) => `[BackupManager] Removed leftover temporary file "${join(backupDir, name)}"`).sort())
})
