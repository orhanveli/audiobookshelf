import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { users } from '../../src/db/schema'
import type { Plan3Ports } from '../../src/ports'
import { useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall } from '../helpers/recording-ports'
import { signedInApp, type Who } from './helpers'

useTempDir()

async function setup(ports?: Plan3Ports) {
  const app = await signedInApp(ports)
  const send = (who: Who, method: string, path: string, body?: unknown) => app.request(who, path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { ...app, send }
}

const named = (calls: PortCall[], method: string, event?: string) => calls.filter((c) => c.method === method && (event === undefined || c.args[0] === event))

describe('item writes (legacy LibraryItemController)', () => {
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
  })

  test('a payload without mediaPayload, or a null author or chapter, answers the 500 page (legacy exits the process)', async () => {
    const { send, ids } = await setup()
    expect((await send('admin', 'POST', '/items/batch/update', [{ id: ids.ebook }])).status).toBe(500)
    expect((await send('admin', 'PATCH', `/items/${ids.solo}/media`, { metadata: { authors: [null] } })).status).toBe(500)
    expect((await send('admin', 'POST', `/items/${ids.solo}/chapters`, { chapters: [null] })).status).toBe(500)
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
