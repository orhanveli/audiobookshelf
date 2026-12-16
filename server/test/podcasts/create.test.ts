import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraries, libraryFolders, podcasts } from '../../src/db/schema'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import type { PodcastCoverDownloader } from '../../src/services/podcasts/create'
import { login, logs, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

/** App on the fixture, with the podcast library's folder moved to a real temp dir, recording ports and an admin token. */
async function setup() {
  const rec = recordingPorts()
  const { app, deps } = await makeApp({ ports: rec.ports })
  const library = (await deps.db.select().from(libraries).where(eq(libraries.mediaType, 'podcast')))[0]!
  const folderPath = mkdtempSync(join(tmpdir(), 'abs-podcasts-'))
  await deps.db.update(libraryFolders).set({ path: folderPath }).where(eq(libraryFolders.libraryId, library.id))
  const folder = (await deps.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, library.id)))[0]!
  const token = (await (await login(app, 'admin')).json()).user.accessToken as string
  const call = (path: string, body: unknown) => post(app, `/api${path}`, body, { authorization: `Bearer ${token}` })
  return { app, deps, rec, library, folder, call }
}

/** A fake of A2's `uploadCoverFromUrl` (not merged): writes `cover.jpg` into the item folder and records its arguments. */
function fakeCovers(answer: 'cover' | 'error' = 'cover') {
  const calls: Array<[LibraryItemExpanded, string, boolean | undefined]> = []
  const covers: PodcastCoverDownloader = {
    async uploadCoverFromUrl(item, url, force) {
      calls.push([item, url, force])
      if (answer === 'error') return { error: 'Failed to download image from url' }
      const cover = join(item.path!, 'cover.jpg')
      writeFileSync(cover, 'jpeg bytes')
      return { cover }
    }
  }
  return { covers, calls }
}

describe('POST /podcasts', () => {
  test('creates the folder and rows, downloads the cover into the podcast folder, emits item_added, then turns on the cron', async () => {
    const { deps, rec, library, folder, call } = await setup()
    const { covers, calls } = fakeCovers()
    Object.assign(deps.areas.items, covers)
    const path = join(folder.path!, 'Shows', 'New Show')
    const res = await call('/podcasts', { libraryId: library.id, folderId: folder.id, path, media: { metadata: { title: 'The New Show', imageUrl: 'https://example.com/c.jpg' }, autoDownloadEpisodes: true } })
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(existsSync(path)).toBe(true)
    expect([body.path, body.relPath, body.mediaType, body.media.metadata.title]).toEqual([path, 'Shows/New Show', 'podcast', 'The New Show'])
    // legacy answers its freshly created instance: no `scanVersion` key
    expect('scanVersion' in body).toBe(false)
    // The cover: A2 is asked to put it into the item folder whatever `storeCoverWithItem` says (legacy's `forceLibraryItemFolder`)
    expect(calls.map(([item, url, force]) => [item.id, url, force])).toEqual([[body.id, 'https://example.com/c.jpg', true]])
    expect(body.media.coverPath).toBe(join(path, 'cover.jpg'))
    expect(body.libraryFiles[0].metadata).toMatchObject({ filename: 'cover.jpg', ext: 'jpg', path: join(path, 'cover.jpg'), relPath: 'cover.jpg', size: 10 })
    // Stored as legacy's object literal, keys in its order
    const stored = JSON.parse(deps.sqlite.query<{ libraryFiles: string }, [string]>('SELECT libraryFiles FROM libraryItems WHERE id = ?').get(body.id)!.libraryFiles)
    expect(stored.map((f: any) => Object.keys(f))).toEqual([['ino', 'fileType', 'addedAt', 'updatedAt', 'metadata']])
    expect(Object.keys(stored[0].metadata)).toEqual(['filename', 'ext', 'path', 'relPath', 'size', 'mtimeMs', 'ctimeMs', 'birthtimeMs'])
    const row = (await deps.db.select().from(podcasts).where(eq(podcasts.id, body.media.id)))[0]!
    expect([row.coverPath, row.autoDownloadEpisodes, row.autoDownloadSchedule, row.titleIgnorePrefix]).toEqual([join(path, 'cover.jpg'), true, '0 * * * *', 'New Show'])

    // item_added with the item as answered, then the cron, in legacy's order
    const relevant = rec.calls.filter((c) => c.port === 'realtime' || c.port === 'cron')
    expect(relevant.map((c) => [c.port, c.method, c.args[0]])).toEqual([
      ['realtime', 'libraryItemEmitter', 'item_added'],
      ['cron', 'checkUpdatePodcastCron', relevant[1]!.args[0]]
    ])
    expect((relevant[0]!.args[1] as LibraryItemExpanded).id).toBe(body.id)
    expect((relevant[1]!.args[0] as LibraryItemExpanded).id).toBe(body.id)
  })

  test('a failed cover download is logged and the podcast is created without one; no cron without auto download', async () => {
    const { deps, rec, library, folder, call } = await setup()
    Object.assign(deps.areas.items, fakeCovers('error').covers)
    const res = await call('/podcasts', { libraryId: library.id, folderId: folder.id, path: join(folder.path!, 'P'), media: { metadata: { imageUrl: 'http://example.com/x.jpg' } } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect([body.libraryFiles, body.media.coverPath]).toEqual([[], null])
    expect(logs.error.mock.calls.some((c) => c[1] === '[PodcastController] Download cover error from "http://example.com/x.jpg": Failed to download image from url')).toBe(true)
    expect(rec.calls.some((c) => c.port === 'cron')).toBe(false)
  })

  test('an image URL that does not start with http is not downloaded', async () => {
    const { deps, library, folder, call } = await setup()
    const { covers, calls } = fakeCovers()
    Object.assign(deps.areas.items, covers)
    expect((await call('/podcasts', { libraryId: library.id, folderId: folder.id, path: join(folder.path!, 'Q'), media: { metadata: { imageUrl: 'ftp://example.com/x.jpg' } } })).status).toBe(200)
    expect(calls).toEqual([])
  })
})

describe('POST /podcasts/opml/*', () => {
  test('opml/create hands the raw feed URLs, the folder row and the flag to the podcast manager port', async () => {
    const { rec, library, folder, call } = await setup()
    const res = await call('/podcasts/opml/create', { feeds: ['https://example.com/a.xml'], libraryId: library.id, folderId: folder.id, autoDownloadEpisodes: 1 })
    expect([res.status, await res.text()]).toEqual([200, 'OK'])
    const port = rec.calls.filter((c) => c.port === 'podcastDownloads')
    expect(port.map((c) => [c.method, c.args[0], (c.args[1] as { id: string }).id, c.args[2]])).toEqual([['createPodcastsFromFeedUrls', ['https://example.com/a.xml'], folder.id, true]])
  })

  // Legacy's Sequelize `findByPk` throws on an array, object or boolean id and its process exits (P2-R26): here nothing is found
  test('an array, object or boolean libraryId / folderId is not found, nothing is written', async () => {
    const { deps, rec, library, folder, call } = await setup()
    const create = (libraryId: unknown, folderId: unknown) => call('/podcasts', { libraryId, folderId, path: join(folder.path!, 'X'), media: { metadata: {} } })
    const opml = (libraryId: unknown, folderId: unknown) => call('/podcasts/opml/create', { feeds: ['https://example.com/a.xml'], libraryId, folderId })
    const answers = [await create([library.id], folder.id), await create({ a: 1 }, folder.id), await create(library.id, [folder.id]), await opml(library.id, [folder.id]), await opml(library.id, { a: 1 }), await opml([library.id], folder.id), await create(true, folder.id), await opml(library.id, true)]
    expect(await Promise.all(answers.map(async (res) => [res.status, await res.text()]))).toEqual([
      [404, 'Library not found'],
      [404, 'Library not found'],
      [404, 'Folder not found'],
      [404, 'Folder not found'],
      [404, 'Folder not found'],
      [404, 'Folder not found'],
      [404, 'Library not found'],
      [404, 'Folder not found']
    ])
    expect(existsSync(join(folder.path!, 'X'))).toBe(false)
    expect((await deps.db.select().from(podcasts)).length).toBe(1)
    expect(rec.calls.filter((c) => c.port === 'podcastDownloads')).toEqual([])
  })

  test('opml/parse of an array fails the request (legacy throws in htmlparser2 and its process exits)', async () => {
    const { call } = await setup()
    const res = await call('/podcasts/opml/parse', { opmlText: ['<outline type="rss" xmlUrl="https://example.com/a.xml"/>'] })
    expect(res.status).toBe(500)
  })
})
