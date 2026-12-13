import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Db } from '../../src/db'
import { FilesystemService } from '../../src/services/admin/filesystem'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'abs-fs-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('FilesystemService.getDirectories', () => {
  test('excludes the same folders legacy excludes, joined to the app root; files and symlinks are not directories', async () => {
    const excluded = ['node_modules', 'client', 'server', '.git', 'static', 'build', 'dist', 'metadata', 'config', 'sys', 'proc', '.devcontainer', '.nyc_output', '.github', '.vscode']
    for (const name of [...excluded, 'media', 'audiobooks']) mkdirSync(join(root, name))
    writeFileSync(join(root, 'file.txt'), '')
    symlinkSync(join(root, 'media'), join(root, 'link'))
    const fs = new FilesystemService({ db: {} as Db, appRoot: root })
    expect(await fs.getDirectories(root, 2)).toEqual([
      { path: join(root, 'audiobooks'), dirname: 'audiobooks', level: 2 },
      { path: join(root, 'media'), dirname: 'media', level: 2 }
    ])
    // Elsewhere the same names are listed: only the app root's own folders are hidden.
    const other = new FilesystemService({ db: {} as Db, appRoot: join(root, 'elsewhere') })
    expect((await other.getDirectories(root, 0)).map((d) => d.dirname)).toEqual([...excluded, 'audiobooks', 'media'].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))))
  })

  test('names come sorted by their UTF-8 bytes, as Node (libuv scandir, strcmp) lists them', async () => {
    for (const name of ['b', 'C', 'é', 'a', '_']) mkdirSync(join(root, name))
    const fs = new FilesystemService({ db: {} as Db, appRoot: '/nowhere' })
    expect((await fs.getDirectories(root, 0)).map((d) => d.dirname)).toEqual(['C', '_', 'a', 'b', 'é'])
  })
})

describe('routes', () => {
  useTempDir()

  async function as(username: 'admin' | 'user') {
    const { app, deps } = await makeApp()
    const { user } = (await (await login(app, username)).json()) as { user: { id: string; accessToken: string } }
    const headers = { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }
    return { app, deps, userId: user.id, headers }
  }

  test("POST /filesystem/pathexists: a user with upload permission but no access to the folder's library gets 403", async () => {
    const { app, deps, userId, headers } = await as('user')
    const [books, podcasts] = deps.sqlite.query<{ id: string }, []>("SELECT id FROM libraries ORDER BY mediaType = 'podcast'").all()
    deps.sqlite.run(`UPDATE users SET permissions = json_set(permissions, '$.upload', json('true'), '$.accessAllLibraries', json('false'), '$.librariesAccessible', json(?)) WHERE id = ?`, [JSON.stringify([podcasts!.id]), userId])
    const folder = deps.sqlite.query<{ path: string }, [string]>('SELECT path FROM libraryFolders WHERE libraryId = ?').get(books!.id)!.path
    const send = (folderPath: string) => app.request(`${BASE}/api/filesystem/pathexists`, { method: 'POST', headers, body: JSON.stringify({ directory: 'x', folderPath }) })
    expect((await send(folder)).status).toBe(403)
    const podcastFolder = deps.sqlite.query<{ path: string }, [string]>('SELECT path FROM libraryFolders WHERE libraryId = ?').get(podcasts!.id)!.path
    expect(await (await send(podcastFolder)).json()).toEqual({ exists: false })
  })

  test('legacy throws answered with 500: GET /filesystem with an array or object path', async () => {
    const { app, headers } = await as('admin')
    for (const query of ['path[]=/tmp', 'path[a]=/tmp']) {
      expect((await app.request(`${BASE}/api/filesystem?${query}`, { headers })).status).toBe(500)
    }
    expect(logs.error.mock.calls.flat().join(' ')).not.toContain('Unhandled error')
  })
})
