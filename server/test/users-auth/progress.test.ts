import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { mediaProgresses, users } from '../../src/db/schema'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall } from '../helpers/recording-ports'
import { fixtureItemIds, fixtureJson } from '../helpers/fixture-items'

useTempDir()

async function setup() {
  const recording = recordingPorts()
  const { app, deps } = await makeApp({ ports: recording.ports })
  const { user } = (await (await login(app, 'user')).json()) as { user: { id: string; accessToken: string } }
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`${BASE}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${user.accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const userUpdates = () => recording.calls.filter((c: PortCall) => c.port === 'realtime' && c.method === 'clientEmitter' && c.args[1] === 'user_updated')
  return { app, deps, call, userId: user.id, calls: recording.calls, userUpdates }
}

const { solo, book1, ebook } = fixtureItemIds()
const seriesA = (fixtureJson('item-book-1.json') as { media: { metadata: { series: Array<{ id: string }> } } }).media.metadata.series[0]!.id
const ids = { bookSolo: solo, book1, ebookOnly: ebook, seriesA }

describe('me writes emit user_updated to the user (legacy SocketAuthority.clientEmitter)', () => {
  test('a progress update emits the updated user with its progress', async () => {
    const { call, userId, userUpdates } = await setup()
    expect((await call('PATCH', `/me/progress/${ids.book1}`, { currentTime: 10 })).status).toBe(200)
    const [emit] = userUpdates()
    expect(emit!.args[0]).toBe(userId)
    const payload = emit!.args[2] as { id: string; mediaProgress: Array<{ libraryItemId: string; currentTime: number }> }
    expect(payload.id).toBe(userId)
    expect(payload.mediaProgress.find((p) => p.libraryItemId === ids.book1)!.currentTime).toBe(10)
  })

  test('progress delete, hide, bookmark create / update / delete each emit once', async () => {
    const { deps, call, userId, userUpdates } = await setup()
    const [soloProgress] = await deps.db.select().from(mediaProgresses).where(and(eq(mediaProgresses.mediaItemType, 'book'), eq(mediaProgresses.hideFromContinueListening, false)))
    expect((await call('GET', `/me/progress/${soloProgress!.id}/remove-from-continue-listening`)).status).toBe(200)
    expect((await call('POST', `/me/item/${ids.bookSolo}/bookmark`, { time: 9, title: 'Nine' })).status).toBe(200)
    expect((await call('PATCH', `/me/item/${ids.bookSolo}/bookmark`, { time: 9, title: 'Nine!' })).status).toBe(200)
    expect((await call('DELETE', `/me/item/${ids.bookSolo}/bookmark/9`)).status).toBe(200)
    expect((await call('DELETE', `/me/progress/${soloProgress!.id}`)).status).toBe(200)
    expect(userUpdates().map((c) => c.args[0])).toEqual([userId, userId, userId, userId, userId])
  })

  test('hiding an already hidden item and a failed write emit nothing', async () => {
    const { deps, call, userUpdates } = await setup()
    const hidden = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.hideFromContinueListening, true)))[0]!
    expect((await call('GET', `/me/progress/${hidden.id}/remove-from-continue-listening`)).status).toBe(200)
    expect((await call('PATCH', `/me/item/${ids.bookSolo}/bookmark`, { time: 99, title: 'x' })).status).toBe(404)
    expect(userUpdates()).toEqual([])
  })

  test('batch/update emits once when an entry changed, never when none did', async () => {
    const { call, userUpdates } = await setup()
    expect((await call('PATCH', '/me/progress/batch/update', [{ libraryItemId: '00000000-0000-4000-8000-000000000000' }, { episodeId: 'nope' }])).status).toBe(200)
    expect(userUpdates()).toHaveLength(0)
    expect((await call('PATCH', '/me/progress/batch/update', [{ libraryItemId: ids.book1, currentTime: 3 }, { libraryItemId: ids.bookSolo, currentTime: 4 }])).status).toBe(200)
    expect(userUpdates()).toHaveLength(1)
  })

  test('series hide / readd emit only when the list changes', async () => {
    const { call, userUpdates } = await setup()
    const seriesId = ids.seriesA
    await call('GET', `/me/series/${seriesId}/remove-from-continue-listening`)
    await call('GET', `/me/series/${seriesId}/remove-from-continue-listening`)
    await call('GET', `/me/series/${seriesId}/readd-to-continue-listening`)
    await call('GET', `/me/series/${seriesId}/readd-to-continue-listening`)
    expect(userUpdates()).toHaveLength(2)
  })
})

describe('progress payload (legacy MediaProgress.applyProgressUpdate / createUpdateMediaProgressFromPayload)', () => {
  test('security (P2-R20): the body writes only progress fields, never id, owner, media item, extraData or createdAt', async () => {
    const { deps, call, userId } = await setup()
    const admin = (await deps.db.select().from(users).where(eq(users.username, 'admin')))[0]!
    const before = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, userId))).find((r) => r.extraData?.libraryItemId === ids.book1)!
    const book1Row = () => deps.db.select().from(mediaProgresses).where(and(eq(mediaProgresses.userId, userId), eq(mediaProgresses.id, before.id))).get()
    const forged = { id: 'forged', userId: admin.id, mediaItemId: crypto.randomUUID(), mediaItemType: 'podcastEpisode', podcastId: 'forged', extraData: { forged: true }, createdAt: 1700000000000 }
    expect((await call('PATCH', `/me/progress/${ids.book1}`, { currentTime: 7, ...forged })).status).toBe(200)
    expect(book1Row()).toMatchObject({ id: before.id, userId, mediaItemId: before.mediaItemId, mediaItemType: 'book', podcastId: null, createdAt: before.createdAt, extraData: { libraryItemId: ids.book1 }, currentTime: 7 })
    expect(book1Row()!.extraData).not.toHaveProperty('forged')
    // A new row takes createdAt from the request time, not the body.
    expect((await call('PATCH', `/me/progress/${ids.ebookOnly}`, { currentTime: 1, ...forged })).status).toBe(200)
    const created = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, userId))).find((r) => r.extraData?.libraryItemId === ids.ebookOnly)!
    expect(created.createdAt.valueOf()).toBeGreaterThan(1700000000000)
    expect(await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, admin.id))).toEqual([])
  })

  test('a changed currentTime un-hides the item unless the body hides it; time remaining under 10 s finishes it', async () => {
    const { deps, call } = await setup()
    const row = async () => (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemType, 'book')))[0]!
    expect((await row()).hideFromContinueListening).toBe(true)
    await call('PATCH', `/me/progress/${ids.book1}`, { currentTime: 10, duration: 100 })
    expect((await row()).hideFromContinueListening).toBe(false)
    await call('PATCH', `/me/progress/${ids.book1}`, { currentTime: 95 })
    const finished = await row()
    expect(finished.isFinished).toBe(true)
    expect(finished.finishedAt).toBeInstanceOf(Date)
    expect(finished.extraData).toMatchObject({ progress: 1 })
  })

  test('lastUpdate sets updatedAt', async () => {
    const { deps, call } = await setup()
    await call('PATCH', `/me/progress/${ids.book1}`, { currentTime: 11, lastUpdate: 1700000000000 })
    const row = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemType, 'book')))[0]!
    expect(row.updatedAt.valueOf()).toBe(1700000000000)
  })
})

describe('bookmarks of a deleted item (upstream #5495)', () => {
  test('DELETE removes them; reading, creating and updating stay 404; an unknown bookmark is 404', async () => {
    const { deps, call, userId, userUpdates } = await setup()
    const gone = crypto.randomUUID()
    const stored = () => deps.db.select().from(users).where(eq(users.id, userId)).get()!.bookmarks!
    const kept = stored()
    await deps.db.update(users).set({ bookmarks: [...kept, { libraryItemId: gone, time: 5, title: 'Orphan', createdAt: 1 }] }).where(eq(users.id, userId))
    expect((await call('GET', `/me/bookmarks/${gone}`)).status).toBe(404)
    expect((await call('POST', `/me/item/${gone}/bookmark`, { time: 6, title: 'x' })).status).toBe(404)
    expect((await call('PATCH', `/me/item/${gone}/bookmark`, { time: 5, title: 'x' })).status).toBe(404)
    expect((await call('DELETE', `/me/item/${gone}/bookmark/6`)).status).toBe(404)
    expect(userUpdates()).toHaveLength(0)
    expect((await call('DELETE', `/me/item/${gone}/bookmark/5`)).status).toBe(200)
    expect(stored()).toEqual(kept)
    expect(userUpdates()).toHaveLength(1)
  })
})

describe('GET /me/progress?libraryItemId= (upstream #5276)', () => {
  test('answers only the progress of that item; without a usable id the whole list, as legacy', async () => {
    const { deps, call, userId } = await setup()
    const podcast = deps.sqlite.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
    const episodes = deps.sqlite.query<{ id: string }, []>('SELECT id FROM podcastEpisodes').all().map((e) => e.id)
    for (const id of episodes) await call('PATCH', `/me/progress/${podcast}/${id}`, { currentTime: 1, duration: 100 })
    const get = async (query = '') => ((await (await call('GET', `/me/progress${query}`)).json()) as { mediaProgress: Array<{ libraryItemId: string; episodeId: string | null; userId: string }> }).mediaProgress
    const all = await get()
    const filtered = await get(`?libraryItemId=${podcast}`)
    expect(filtered.map((p) => p.episodeId!).sort()).toEqual([...episodes].sort())
    expect(filtered).toEqual(all.filter((p) => p.libraryItemId === podcast))
    expect(filtered.length).toBeLessThan(all.length)
    expect(filtered.every((p) => p.userId === userId)).toBe(true)
    expect(await get(`?libraryItemId=${crypto.randomUUID()}`)).toEqual([])
    for (const query of ['?libraryItemId=', '?libraryItemId=a&libraryItemId=b', '?other=1']) expect(await get(query)).toEqual(all)
  })
})

describe('route order (legacy ApiRouter)', () => {
  test('GET /me/progress/:id/remove-from-continue-listening is not read as an episode id', async () => {
    const { deps, call } = await setup()
    const [row] = await deps.db.select().from(mediaProgresses).limit(1)
    const res = await call('GET', `/me/progress/${row!.id}/remove-from-continue-listening`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { username: string }).username).toBe('user')
  })

  test('PATCH /me/progress/batch/update is not read as a library item id', async () => {
    const { call } = await setup()
    const res = await call('PATCH', '/me/progress/batch/update', [])
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('Missing request payload')
  })
})

describe('progress bodies legacy cannot answer (porting/users-auth.md)', () => {
  test('batch entries that are null or carry object ids fail like unknown items; the rest apply', async () => {
    const { call, userUpdates } = await setup()
    const res = await call('PATCH', '/me/progress/batch/update', [null, { episodeId: {} }, { libraryItemId: [1] }, { libraryItemId: ids.book1, currentTime: 12 }])
    expect(res.status).toBe(200)
    expect(userUpdates()).toHaveLength(1)
  })

  test('a non-array batch body with a numeric length: each index fails like an unknown item, 200, no emit (legacy exits the process)', async () => {
    const { call, userUpdates } = await setup()
    const res = await call('PATCH', '/me/progress/batch/update', { length: 2 })
    expect(res.status).toBe(200)
    expect(userUpdates()).toHaveLength(0)
  })
})
