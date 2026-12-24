import { describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UploadedFile } from '../../src/http/upload'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { RECORDING_BACKUP_PATH, recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function app(opts: { env?: Record<string, string>; before?: (sqlite: import('bun:sqlite').Database) => void } = {}) {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports, env: opts.env })
  opts.before?.(deps.sqlite)
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string; id: string } }
  const request = (method: string, path: string, init: { body?: unknown; form?: FormData; server?: { timeout: (request: Request, seconds: number) => void } } = {}) =>
    app.request(
      `${BASE}/api${path}`,
      {
        method,
        headers: { authorization: `Bearer ${user.accessToken}`, ...(init.form ? {} : { 'content-type': 'application/json' }) },
        body: init.form ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
      },
      init.server && { server: init.server }
    )
  const itemId = (title: string) => deps.sqlite.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
  const unhandled = () => logs.error.mock.calls.some((args) => String(args[1]).includes('Unhandled error'))
  return { deps, ports, calls, request, itemId, unhandled, adminId: user.id }
}

const backup = (id: string, fullPath: string) => ({ id, key: null, backupDirPath: '/b', datePretty: 'x', fullPath, path: 'p', filename: `${id}.audiobookshelf`, fileSize: 3, createdAt: 1, serverVersion: '2.0.0' })

describe('backups', () => {
  test("GET /backups answers the port's list, path and env flag", async () => {
    const { request } = await app()
    expect(await (await request('GET', '/backups')).json()).toEqual({ backups: [], backupLocation: RECORDING_BACKUP_PATH, backupPathEnvSet: false })
  })

  test("POST /backups calls create() and answers { backups } on ok, legacy's sendStatus(500) when it fails without text", async () => {
    const { ports, request } = await app()
    const list = [backup('2026-12-13T1200', '/b/x')]
    const create = spyOn(ports.backups, 'create').mockResolvedValueOnce({ ok: true, value: list })
    expect(await (await request('POST', '/backups')).json()).toEqual({ backups: list })
    create.mockResolvedValueOnce({ ok: false, status: 500 })
    const failed = await request('POST', '/backups')
    expect([failed.status, await failed.text(), failed.headers.get('content-type')]).toEqual([500, 'Internal Server Error', 'text/plain; charset=utf-8'])
    expect(create).toHaveBeenCalledTimes(2)
  })

  test('POST /backups lifts the idle timeout before create(): nothing is sent while a long backup runs', async () => {
    const { ports, request } = await app()
    const order: unknown[] = []
    spyOn(ports.backups, 'create').mockImplementation(() => (order.push('create'), Promise.resolve({ ok: true, value: [] })))
    const server = { timeout: (req: Request, seconds: number) => void order.push([new URL(req.url).pathname, seconds]) }
    expect((await request('POST', '/backups', { server })).status).toBe(200)
    expect(order).toEqual([[`${BASE}/api/backups`, 0], 'create'])
  })

  test('GET /backups/:id/apply lifts the idle timeout before apply(), and only for an admin', async () => {
    const { ports, request, deps } = await app()
    const order: unknown[] = []
    spyOn(ports.backups, 'list').mockReturnValue([backup('b1', '/b/x')])
    spyOn(ports.backups, 'apply').mockImplementation(() => (order.push('apply'), Promise.resolve({ ok: true, value: undefined })))
    const server = { timeout: (req: Request, seconds: number) => void order.push([new URL(req.url).pathname, seconds]) }
    expect((await request('GET', '/backups/b1/apply', { server })).status).toBe(200)
    expect(order).toEqual([[`${BASE}/api/backups/b1/apply`, 0], 'apply'])
    deps.sqlite.run("UPDATE users SET type = 'user' WHERE username = 'admin'")
    expect((await request('GET', '/backups/b1/apply', { server })).status).toBe(403)
    expect(order).toHaveLength(2)
  })

  test('DELETE, download and apply find the backup in the list; download sends the file with legacy raw Content-disposition', async () => {
    const { deps, ports, request } = await app()
    const file = join(deps.config.metadataPath, 'x.audiobookshelf')
    mkdirSync(deps.config.metadataPath, { recursive: true })
    writeFileSync(file, 'zip')
    const entry = backup('2026-12-13T1200', file)
    spyOn(ports.backups, 'list').mockReturnValue([entry])
    spyOn(ports.backups, 'filePath').mockReturnValue(file)
    const remove = spyOn(ports.backups, 'remove').mockResolvedValue()
    const apply = spyOn(ports.backups, 'apply').mockResolvedValue({ ok: false, status: 500, message: 'Invalid backup file. Does not include absdatabase.sqlite.' })

    const download = await request('GET', `/backups/${entry.id}/download`)
    expect([download.status, download.headers.get('content-disposition'), await download.text()]).toEqual([200, `attachment; filename=${entry.filename}`, 'zip'])
    const applied = await request('GET', `/backups/${entry.id}/apply`)
    expect([applied.status, await applied.text()]).toEqual([500, 'Invalid backup file. Does not include absdatabase.sqlite.'])
    expect(apply).toHaveBeenCalledWith(entry.id, expect.any(String))
    expect(await (await request('DELETE', `/backups/${entry.id}`)).json()).toEqual({ backups: [entry] })
    expect(remove).toHaveBeenCalledWith(entry.id)
  })

  test('download with USE_X_ACCEL answers 204 and the X-Accel-Redirect path', async () => {
    const { ports, request } = await app({ env: { USE_X_ACCEL: '/protected' } })
    spyOn(ports.backups, 'list').mockReturnValue([backup('b1', '/backups/b 1.audiobookshelf')])
    spyOn(ports.backups, 'filePath').mockReturnValue('/backups/b 1.audiobookshelf')
    const res = await request('GET', '/backups/b1/download')
    expect([res.status, res.headers.get('x-accel-redirect')]).toEqual([204, '/protected/backups/b%201.audiobookshelf'])
  })

  test('upload hands the one `file` part to the port and leaves no temp file', async () => {
    const { deps, ports, request } = await app()
    const upload = spyOn(ports.backups, 'upload').mockResolvedValue({ ok: true, value: [] })
    const form = new FormData()
    form.append('file', new Blob(['zip']), 'mine.audiobookshelf')
    expect(await (await request('POST', '/backups/upload', { form })).json()).toEqual({ backups: [] })
    const file = upload.mock.calls[0]![0] as UploadedFile
    expect([file.name, file.size]).toEqual(['mine.audiobookshelf', 3])
    expect(readdirSync(join(deps.config.metadataPath, 'tmp'))).toEqual([])
  })

  test('POST /backups/upload lifts the idle timeout before it reads the file, and only for an admin', async () => {
    const { ports, request, deps } = await app()
    const order: unknown[] = []
    spyOn(ports.backups, 'upload').mockImplementation(() => (order.push('upload'), Promise.resolve({ ok: true, value: [] })))
    const server = { timeout: (req: Request, seconds: number) => void order.push([new URL(req.url).pathname, seconds]) }
    const form = new FormData()
    form.append('file', new Blob(['zip']), 'mine.audiobookshelf')
    expect((await request('POST', '/backups/upload', { form, server })).status).toBe(200)
    expect(order).toEqual([[`${BASE}/api/backups/upload`, 0], 'upload'])
    deps.sqlite.run("UPDATE users SET type = 'user' WHERE username = 'admin'")
    expect((await request('POST', '/backups/upload', { form, server })).status).toBe(403)
    expect(order).toHaveLength(2)
  })

  test('upload with two `file` parts: 500 where legacy exits (P2-R26), the port is not called, temp files removed', async () => {
    const { deps, calls, request, unhandled } = await app()
    const form = new FormData()
    form.append('file', new Blob(['a']), 'a.audiobookshelf')
    form.append('file', new Blob(['b']), 'b.audiobookshelf')
    const res = await request('POST', '/backups/upload', { form })
    expect(res.status).toBe(500)
    expect(unhandled()).toBe(false)
    expect(calls.filter((c) => c.method === 'upload')).toEqual([])
    expect(readdirSync(join(deps.config.metadataPath, 'tmp'))).toEqual([])
  })

  test('PATCH /backups/path makes the folder, saves the setting, then reloads through the port', async () => {
    const { deps, ports, request } = await app({ env: { BACKUP_PATH: '/env/backups' } })
    const updatePath = spyOn(ports.backups, 'updatePath').mockResolvedValue()
    const target = join(deps.config.metadataPath, 'elsewhere')
    mkdirSync(deps.config.metadataPath, { recursive: true })
    const res = await request('PATCH', '/backups/path', { body: { path: `${target}/` } })
    expect([res.status, await res.text()]).toEqual([200, 'OK'])
    expect(existsSync(target)).toBe(true)
    const saved = JSON.parse(deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value)
    expect(saved.backupPath).toBe(target)
    expect(updatePath).toHaveBeenCalledWith(target)
    expect(logs.warn.mock.calls.some((args) => String(args[1]).includes('BACKUP_PATH'))).toBe(true)

    const same = await request('PATCH', '/backups/path', { body: { path: RECORDING_BACKUP_PATH } })
    expect([same.status, await same.text()]).toEqual([200, 'Backup path unchanged'])
    expect(updatePath).toHaveBeenCalledTimes(1)
  })
})

describe('tools', () => {
  test('encode-m4b while the item is encoding: 400 and no new encode; otherwise the port gets the user, item and query', async () => {
    const { ports, request, itemId, adminId } = await app()
    const id = itemId('Book Solo')
    const isEncoding = spyOn(ports.mediaTools, 'isEncoding').mockReturnValueOnce(true)
    const encode = spyOn(ports.mediaTools, 'encodeM4b')
    const busy = await request('POST', `/tools/item/${id}/encode-m4b`)
    expect([busy.status, await busy.text()]).toEqual([400, 'Audiobook is already processing'])
    expect(encode).not.toHaveBeenCalled()

    expect((await request('POST', `/tools/item/${id}/encode-m4b?bitrate=64k&codec=aac`)).status).toBe(200)
    expect(isEncoding).toHaveBeenLastCalledWith(id)
    const [user, item, options] = encode.mock.calls[0]!
    expect([user.id, (item as LibraryItemExpanded).id, options]).toEqual([adminId, id, { bitrate: '64k', codec: 'aac' }])
  })

  test("encode-m4b on a missing or invalid item: legacy's 404 text, checked before the book check (a missing podcast too)", async () => {
    const { calls, request, itemId, deps } = await app()
    const podcast = deps.sqlite.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
    const [solo, book1] = [itemId('Book Solo'), itemId('Book 1')]
    deps.sqlite.run('UPDATE libraryItems SET isMissing = 1 WHERE id IN (?, ?)', [solo, podcast])
    deps.sqlite.run('UPDATE libraryItems SET isInvalid = 1 WHERE id = ?', [book1])
    for (const id of [solo, book1, podcast]) {
      const res = await request('POST', `/tools/item/${id}/encode-m4b`)
      expect([res.status, await res.text()]).toEqual([404, 'Audiobook not found'])
    }
    expect(calls.filter((c) => c.port === 'mediaTools')).toEqual([])
  })

  test("embed while the item is queued or processing: legacy's 400 text on the single and batch routes, no embed", async () => {
    const { ports, request, itemId } = await app()
    spyOn(ports.mediaTools, 'isEmbedding').mockReturnValue(true)
    const embed = spyOn(ports.mediaTools, 'embedMetadata')
    const solo = itemId('Book Solo')
    for (const res of [await request('POST', `/tools/item/${solo}/embed-metadata`), await request('POST', '/tools/batch/embed-metadata', { body: { libraryItemIds: [solo] } })]) {
      expect([res.status, await res.text()]).toEqual([400, 'Library item is already in queue or processing'])
    }
    expect(embed).not.toHaveBeenCalled()
  })

  test('cancel encode calls the port only for a running encode', async () => {
    const { ports, request, itemId } = await app()
    const id = itemId('Book Solo')
    spyOn(ports.mediaTools, 'isEncoding').mockReturnValue(true)
    const cancel = spyOn(ports.mediaTools, 'cancelEncode').mockResolvedValue()
    expect((await request('DELETE', `/tools/item/${id}/encode-m4b`)).status).toBe(200)
    expect(cancel).toHaveBeenCalledWith(id)
  })

  test("embed-metadata passes legacy's two flags, and a batch its items in body order", async () => {
    const { ports, request, itemId } = await app()
    const embed = spyOn(ports.mediaTools, 'embedMetadata')
    const [solo, book1] = [itemId('Book Solo'), itemId('Book 1')]
    expect((await request('POST', `/tools/item/${solo}/embed-metadata?forceEmbedChapters=1&backup=true`)).status).toBe(200)
    expect((await request('POST', '/tools/batch/embed-metadata?backup=1', { body: { libraryItemIds: [book1, solo] } })).status).toBe(200)
    expect(embed.mock.calls.map(([, items, options]) => [(items as LibraryItemExpanded[]).map((i) => i.id), options])).toEqual([
      [[solo], { forceEmbedChapters: true, backup: false }],
      [[book1, solo], { forceEmbedChapters: false, backup: true }]
    ])
  })

  test('batch embed with an item the admin cannot see: 403 before any port call', async () => {
    // Book Solo is explicit; this admin may not see explicit content.
    const { calls, request, itemId } = await app({
      before: (sqlite) => sqlite.run(`UPDATE users SET permissions = json_set(permissions, '$.accessExplicitContent', json('false')) WHERE username = 'admin'`)
    })
    const res = await request('POST', '/tools/batch/embed-metadata', { body: { libraryItemIds: [itemId('Book 1'), itemId('Book Solo')] } })
    expect(res.status).toBe(403)
    expect(calls.filter((c) => c.port === 'mediaTools')).toEqual([{ port: 'mediaTools', method: 'isEmbedding', args: [itemId('Book 1')] }])
    // The single-item routes check the same access in the middleware.
    expect((await request('POST', `/tools/item/${itemId('Book Solo')}/embed-metadata`)).status).toBe(403)
  })

  test('batch embed: 500 where legacy throws and its process exits (P2-R26): not iterable, or an id findByPk refuses', async () => {
    const { calls, request, itemId, unhandled } = await app()
    for (const libraryItemIds of [{ length: 1 }, [itemId('Book 1'), {}], [true], [['x']]]) {
      expect((await request('POST', '/tools/batch/embed-metadata', { body: { libraryItemIds } })).status).toBe(500)
    }
    expect(unhandled()).toBe(false)
    expect(calls.filter((c) => c.method === 'embedMetadata')).toEqual([])
  })
})
