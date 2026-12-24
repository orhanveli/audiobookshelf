import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { books, podcasts, series, users } from '../../src/db/schema'
import type { Plan3Ports } from '../../src/ports'
import type { BookExpanded } from '../../src/services/library-items'
import { logPrefix, logs, useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall, wrongRecipients } from '../helpers/recording-ports'
import { signedInApp, type Who } from './helpers'

useTempDir()

async function setup(ports?: Plan3Ports) {
  const app = await signedInApp(ports)
  const send = (who: Who, method: string, path: string, body?: unknown) => app.request(who, path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { ...app, send }
}

const named = (calls: PortCall[], method: string, event?: string) => calls.filter((c) => c.method === method && (event === undefined || c.args[0] === event))

describe('item writes (legacy LibraryItemController)', () => {
  test('batch scan: an item whose scan fails is logged and the next one is scanned', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids, deps } = await setup(ports)
    const { promise: recounted, resolve } = Promise.withResolvers<string>()
    spyOn(deps.filterData, 'resetLibraryIssuesFilterData').mockImplementation(async (libraryId) => resolve(libraryId))
    // The recording port rejects every scan.
    expect((await send('admin', 'POST', '/items/batch/scan', { libraryItemIds: [ids.solo, ids.book1] })).status).toBe(200)
    await recounted
    expect(named(calls, 'scanLibraryItem').map((c) => c.args[0] as string).sort()).toEqual([ids.solo, ids.book1].sort())
    for (const id of [ids.solo, ids.book1]) expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), `[LibraryItemController] Batch scan failed for library item "${id}"`, expect.any(Error))
  })

  test('updateMedia emits item_updated with the item and checks the podcast cron when auto download changes', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids } = await setup(ports)
    const res = await send('admin', 'PATCH', `/items/${ids.podcast}/media`, { autoDownloadEpisodes: true })
    expect(res.status).toBe(200)
    expect((await res.json()).updated).toBe(true)
    const [cron] = named(calls, 'checkUpdatePodcastCron')
    expect((cron!.args[0] as { id: string }).id).toBe(ids.podcast)
    const [emit] = named(calls, 'libraryItemEmitter', 'item_updated')
    expect(emit!.args[1]).toMatchObject({ id: ids.podcast, media: { autoDownloadEpisodes: true } })
  })

  test('updateMedia without an auto download change does not touch the cron', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids } = await setup(ports)
    await send('admin', 'PATCH', `/items/${ids.podcast}/media`, { metadata: { title: 'Renamed' } })
    expect(named(calls, 'checkUpdatePodcastCron')).toHaveLength(0)
    expect(named(calls, 'libraryItemEmitter', 'item_updated')).toHaveLength(1)
  })

  test('batchUpdate emits item_updated but never checks the podcast cron (legacy quirk)', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids } = await setup(ports)
    const res = await send('admin', 'POST', '/items/batch/update', [{ id: ids.podcast, mediaPayload: { autoDownloadEpisodes: true } }])
    expect(await res.json()).toEqual({ success: true, updates: 1 })
    expect(named(calls, 'checkUpdatePodcastCron')).toHaveLength(0)
    expect(named(calls, 'libraryItemEmitter', 'item_updated')).toHaveLength(1)
  })

  test('a new author emits author_added; dropping an author who keeps other books emits author_updated', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids } = await setup(ports)
    await send('admin', 'PATCH', `/items/${ids.solo}/media`, { metadata: { authors: [{ name: 'Author Two' }, { name: 'Fresh Author' }] } })
    const [added] = named(calls, 'emitter', 'author_added')
    expect(Object.keys(added!.args[1] as object)).toEqual(['id', 'asin', 'name', 'description', 'imagePath', 'libraryId', 'addedAt', 'updatedAt'])
    expect(added!.args[1]).toMatchObject({ name: 'Fresh Author' })

    // Author One also writes Book Solo now, so taking them off Book 1 leaves one book
    await send('admin', 'PATCH', `/items/${ids.solo}/media`, { metadata: { authors: [{ name: 'Author Two' }, { name: 'Fresh Author' }, { name: 'Author One' }] } })
    await send('admin', 'PATCH', `/items/${ids.book1}/media`, { metadata: { authors: [{ name: 'Author Two' }] } })
    const updated = named(calls, 'emitter', 'author_updated').map((c) => c.args[1] as { name: string; numBooks: number })
    // Author One is taken off Book 1 (one book left); Author Two, an existing author, is added to it (now two books)
    expect(updated.slice(-2).map(({ name, numBooks }) => [name, numBooks])).toEqual([
      ['Author One', 1],
      ['Author Two', 2]
    ])
    expect(named(calls, 'emitter', 'author_removed')).toHaveLength(0)
    expect(wrongRecipients(calls)).toEqual([])
  })

  test('batch update and batch delete refuse an item the user cannot see (403), before writing anything', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids, deps } = await setup(ports)
    // `tagged` cannot see Book 1 (tag `adult`); give it update and delete
    const tagged = (await deps.db.select().from(users).where(eq(users.username, 'tagged')))[0]!
    await deps.db
      .update(users)
      .set({ permissions: { ...tagged.permissions!, update: true, delete: true } })
      .where(eq(users.id, tagged.id))
    const update = await send('tagged', 'POST', '/items/batch/update', [
      { id: ids.ebook, mediaPayload: { tags: ['x'] } },
      { id: ids.book1, mediaPayload: { tags: ['x'] } }
    ])
    expect(update.status).toBe(403)
    const del = await send('tagged', 'POST', '/items/batch/delete', { libraryItemIds: [ids.ebook, ids.book1] })
    expect(del.status).toBe(403)
    expect(calls.filter((c) => c.port === 'realtime')).toHaveLength(0)
    // control: the same user and permissions on visible items only pass, so the 403 above is the access check
    expect((await send('tagged', 'POST', '/items/batch/update', [{ id: ids.ebook, mediaPayload: { tags: ['x'] } }])).status).toBe(200)
    expect((await send('tagged', 'POST', '/items/batch/delete', { libraryItemIds: [ids.ebook] })).status).toBe(200)
  })

  // Upstream #5423: legacy checks only the admin role here.
  test.each([
    ['library', (podcastLibrary: string) => ({ accessAllLibraries: false, librariesAccessible: [podcastLibrary] })],
    ['tag', () => ({ accessAllTags: false, itemTagsSelected: ['hidden'], selectedTagsNotAccessible: true })],
    ['explicit content', () => ({ accessExplicitContent: false })]
  ] as Array<[string, (podcastLibrary: string) => object]>)('batch scan and batch quick match refuse an admin who cannot see one of the items (403), before starting anything: %s', async (_name, limits) => {
    const { ports, calls } = recordingPorts()
    const { send, ids, deps } = await setup(ports)
    const match = spyOn(deps.areas.metadata, 'quickMatchLibraryItem').mockResolvedValue({ warning: 'none' })
    const podcastLibrary = (await deps.libraryItems.getExpandedById(ids.podcast))!.libraryId!
    await deps.db.update(podcasts).set({ explicit: false, tags: [] })
    await deps.db.update(books).set({ explicit: true, tags: ['hidden'] }).where(eq(books.id, (await deps.libraryItems.getExpandedById(ids.solo))!.mediaId!))
    const admin = (await deps.db.select().from(users).where(eq(users.username, 'admin')))[0]!
    await deps.db
      .update(users)
      .set({ permissions: { ...admin.permissions!, ...limits(podcastLibrary) } })
      .where(eq(users.id, admin.id))
    const scanned = () => calls.filter((c) => c.method === 'scanLibraryItem').map((c) => c.args[0])
    for (const path of ['/items/batch/scan', '/items/batch/quickmatch']) {
      expect((await send('admin', 'POST', path, { libraryItemIds: [ids.podcast, ids.solo] })).status).toBe(403)
    }
    await Bun.sleep(20)
    expect(scanned()).toEqual([])
    expect(match).not.toHaveBeenCalled()
    // control: the visible item alone passes
    for (const path of ['/items/batch/scan', '/items/batch/quickmatch']) expect((await send('admin', 'POST', path, { libraryItemIds: [ids.podcast] })).status).toBe(200)
    for (let i = 0; i < 100 && !calls.some((c) => c.method === 'clientEmitter'); i++) await Bun.sleep(10)
    expect(scanned()).toEqual([ids.podcast])
    expect(match).toHaveBeenCalledTimes(1)
  })

  // Upstream #5008: legacy stores '', which sorts as 0, before every number.
  test('a blank series sequence is stored as null, on a new and on an existing link', async () => {
    const { send, ids, deps } = await setup()
    const sequences = async (id: string) => ((await deps.libraryItems.getExpandedById(id))!.media as BookExpanded).series.map((s) => s.bookSeries.sequence)
    for (const [id, sequence] of [[ids.solo, ''], [ids.ebook, '  '], [ids.book1, '']] as const) {
      expect((await send('admin', 'PATCH', `/items/${id}/media`, { metadata: { series: [{ name: 'Series A', sequence }] } })).status).toBe(200)
      expect(await sequences(id)).toEqual([null])
    }
    await send('admin', 'PATCH', `/items/${ids.solo}/media`, { metadata: { series: [{ name: 'Series A', sequence: '0' }] } })
    expect(await sequences(ids.solo)).toEqual(['0'])
  })

  test('the inputs on which legacy exits the process answer crash from the service, after the earlier writes (P2-R26)', async () => {
    const { send, ids, deps } = await setup()
    const admin = (await deps.db.select().from(users).where(eq(users.username, 'admin')))[0]!
    const solo = (await deps.libraryItems.getExpandedById(ids.solo))!
    const book1 = (await deps.libraryItems.getExpandedById(ids.book1))!
    const { update, deleter } = deps.areas.items
    // batch/update: the first entry is written, the null payload crashes, the third entry is never reached
    expect(
      await update.batchUpdate(admin, [
        { id: ids.ebook, mediaPayload: { tags: ['first'] } },
        { id: ids.solo, mediaPayload: null },
        { id: ids.book1, mediaPayload: { tags: ['third'] } }
      ])
    ).toEqual({ kind: 'crash' })
    expect((await deps.libraryItems.getExpandedById(ids.ebook))!.media.tags).toEqual(['first'])
    expect((await deps.libraryItems.getExpandedById(ids.book1))!.media.tags).not.toEqual(['third'])
    expect(await update.batchUpdate(admin, [{ id: ids.ebook }])).toEqual({ kind: 'crash' })
    expect(await update.batchUpdate(admin, [{ id: { x: 1 }, mediaPayload: {} }])).toEqual({ kind: 'crash' })
    expect(await update.updateMedia(admin, solo, { metadata: { authors: [null] } })).toEqual({ kind: 'crash' })
    expect(await update.updateMedia(admin, solo, { metadata: { series: [null] } })).toEqual({ kind: 'crash' })
    expect(await update.updateChapters(admin, book1, { chapters: [null] })).toEqual({ kind: 'crash' })
    // admin has no `delete`, so batchDelete runs as root
    const adminRow = (await deps.db.select().from(users).where(eq(users.username, 'admin')))[0]!
    expect(adminRow.permissions?.delete, 'fixture precondition: admin has no delete permission').toBe(false)
    const root = (await deps.db.select().from(users).where(eq(users.username, 'root')))[0]!
    expect(await deleter.batchDelete(root, [{}], false)).toEqual({ crash: true })
    expect(await deleter.batchDelete(root, [[ids.ebook]], false)).toEqual({ crash: true })
    expect(await deps.areas.items.read.batchScanItems([{}])).toBe('crash')
    expect(await deps.areas.items.read.batchScanItems([[ids.ebook]])).toBe('crash')
    // and through the route, the 500 page
    expect((await send('admin', 'POST', '/items/batch/update', [{ id: ids.ebook }])).status).toBe(500)
  })

  test('where legacy does not exit, it answers as legacy: a primitive mediaPayload is a no-op, a series list with an invalid entry before a null one is ignored, such chapters are a 400', async () => {
    const { send, ids, deps } = await setup()
    const primitive = await send('admin', 'POST', '/items/batch/update', [{ id: ids.ebook, mediaPayload: 'abc' }])
    expect([primitive.status, await primitive.json()]).toEqual([200, { success: true, updates: 0 }])
    // A podcast reads `mediaPayload.autoDownloadSchedule` before the cron check: a primitive is a no-op there too
    const podcastPrimitive = await send('admin', 'POST', '/items/batch/update', [{ id: ids.podcast, mediaPayload: 'abc' }])
    expect([podcastPrimitive.status, await podcastPrimitive.json()]).toEqual([200, { success: true, updates: 0 }])
    const seriesNames = async () => ((await deps.libraryItems.getExpandedById(ids.book1))!.media as BookExpanded).series.map((se) => se.name)
    const before = await seriesNames()
    const series = await send('admin', 'PATCH', `/items/${ids.book1}/media`, { metadata: { series: [{ name: 5 }, null] } })
    expect(series.status).toBe(200)
    expect(await seriesNames()).toEqual(before)
    expect((await send('admin', 'POST', `/items/${ids.book1}/chapters`, { chapters: [{ title: 'x' }, null] })).status).toBe(400)
  })

  test('updateMedia checks the emptied series before the authors, as legacy: series_removed comes before author_added', async () => {
    const { ports, calls } = recordingPorts()
    const { send, ids } = await setup(ports)
    // Book 1 is Series A's only book
    const res = await send('admin', 'PATCH', `/items/${ids.book1}/media`, { metadata: { series: [], authors: [{ name: 'Author One' }, { name: 'Brand New Author' }] } })
    expect(res.status).toBe(200)
    const events = calls.filter((c) => c.method === 'emitter' || c.method === 'libraryItemEmitter').map((c) => c.args[0])
    expect(events.filter((e) => ['series_removed', 'author_added', 'item_updated'].includes(e as string))).toEqual(['series_removed', 'author_added', 'item_updated'])
    expect(wrongRecipients(calls)).toEqual([])
  })

  test('on the null-author crash, the series emptied just before is already deleted (legacy order)', async () => {
    const { send, ids, deps } = await setup()
    const seriesA = (await deps.db.select().from(series).where(eq(series.name, 'Series A')))[0]!
    expect((await send('admin', 'PATCH', `/items/${ids.book1}/media`, { metadata: { series: [], authors: [null] } })).status).toBe(500)
    expect(await deps.db.select().from(series).where(eq(series.id, seriesA.id))).toEqual([])
  })

  test('a cover url needs upload permission (403); a failed download answers its error (400)', async () => {
    const { send, ids, deps } = await setup()
    const admin = (await deps.db.select().from(users).where(eq(users.username, 'admin')))[0]!
    // loopback without the SSRF whitelist: the download is refused
    const res = await send('admin', 'PATCH', `/items/${ids.solo}/media`, { url: 'http://127.0.0.1/x.jpg' })
    expect([res.status, await res.text()]).toEqual([400, 'Failed to download image from url'])
    await deps.db
      .update(users)
      .set({ permissions: { ...admin.permissions!, upload: false } })
      .where(eq(users.id, admin.id))
    expect((await send('admin', 'PATCH', `/items/${ids.solo}/media`, { url: 'http://127.0.0.1/x.jpg' })).status).toBe(403)
  })
})
