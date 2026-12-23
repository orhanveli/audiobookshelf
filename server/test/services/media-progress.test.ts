import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { mediaProgresses, users } from '../../src/db/schema'
import { createUpdateMediaProgress, findMediaProgress } from '../../src/services/media-progress'
import { logs, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const user = async (name: string) => (await deps.db.select().from(users).where(eq(users.username, name)))[0]!
  const item = (title: string) => deps.sqlite.query<{ id: string; mediaId: string }, [string]>('SELECT li.id, li.mediaId FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE coalesce(b.title, p.title) = ?').get(title)!
  const episode = (title: string) => deps.sqlite.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get(title)!.id
  return { deps, user, item, episode }
}

describe('createUpdateMediaProgress (legacy User.createUpdateMediaProgressFromPayload)', () => {
  test('creates a book progress row in legacy shape', async () => {
    const { deps, user, item } = await setup()
    const admin = await user('admin')
    const book1 = item('Book 1')
    const res = await createUpdateMediaProgress(deps.db, admin, { libraryItemId: book1.id, duration: 6, currentTime: 2, progress: 0.25 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    const row = (await findMediaProgress(deps.db, admin.id, book1.mediaId))!
    expect(row).toEqual(res.mediaProgress)
    expect(row).toMatchObject({ mediaItemId: book1.mediaId, mediaItemType: 'book', podcastId: null, duration: 6, currentTime: 2, isFinished: false, hideFromContinueListening: false, ebookLocation: null, ebookProgress: 0, finishedAt: null, extraData: { libraryItemId: book1.id, progress: 0.25 } })
  })

  test('two concurrent first updates leave one row, with the later one applied (upstream #3845)', async () => {
    const { deps, user, item, episode } = await setup()
    const admin = await user('admin')
    const book1 = item('Book 1')
    const ep2 = episode('Episode Two')
    const rows = (mediaItemId: string) => deps.db.select().from(mediaProgresses).where(and(eq(mediaProgresses.userId, admin.id), eq(mediaProgresses.mediaItemId, mediaItemId)))
    const both = (payload: Record<string, unknown>) => Promise.all([10, 20].map((currentTime) => createUpdateMediaProgress(deps.db, admin, { ...payload, duration: 100, currentTime, progress: currentTime / 100 })))
    const results = await both({ libraryItemId: book1.id })
    const saved = await rows(book1.mediaId)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ currentTime: 20, extraData: { libraryItemId: book1.id, progress: 0.2 } })
    expect(results.map((r) => 'mediaProgress' in r && r.mediaProgress.id)).toEqual([saved[0]!.id, saved[0]!.id])
    await both({ libraryItemId: item('Fixture Podcast').id, episodeId: ep2 })
    expect(await rows(ep2)).toHaveLength(1)
  })

  test('of two concurrent first local syncs the newer one stays, whichever is written first (upstream #3845)', async () => {
    const { deps, user, item } = await setup()
    const admin = await user('admin')
    const older = { currentTime: 100, lastUpdate: 1_700_000_000_000 }
    const newer = { currentTime: 900, lastUpdate: 1_700_000_100_000 }
    for (const [title, payloads] of [['Book 1', [newer, older]], ['Book Solo', [older, newer]]] as const) {
      const { id, mediaId } = item(title)
      logs.info.mockClear()
      await Promise.all(payloads.map((p) => createUpdateMediaProgress(deps.db, admin, { libraryItemId: id, duration: 1000, ...p })))
      const rows = await deps.db.select().from(mediaProgresses).where(and(eq(mediaProgresses.userId, admin.id), eq(mediaProgresses.mediaItemId, mediaId)))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ currentTime: 900, updatedAt: new Date(newer.lastUpdate), extraData: { progress: 0.9 } })
      // One log line per write of updatedAt: the skipped older sync writes none.
      expect(logs.info.mock.calls.filter((c: unknown[]) => String(c[1]).includes('Manually setting updatedAt'))).toHaveLength(payloads[0] === newer ? 1 : 2)
    }
  })

  test('a new row without a usable progress gets the percentage of its position (upstream #5468)', async () => {
    const { deps, user, item, episode } = await setup()
    const admin = await user('admin')
    const create = async (payload: Record<string, unknown>) => {
      await deps.db.delete(mediaProgresses).where(eq(mediaProgresses.userId, admin.id))
      const res = await createUpdateMediaProgress(deps.db, admin, { libraryItemId: item('Book 1').id, ...payload })
      if (!('mediaProgress' in res)) throw new Error('expected a progress')
      return res.mediaProgress.extraData!.progress
    }
    expect(await create({ currentTime: 500, duration: 1000 })).toBe(0.5)
    expect(await create({ currentTime: 500, duration: 1000, progress: null })).toBe(0.5)
    expect(await create({ currentTime: 500, duration: 1000, isFinished: false })).toBe(0.5)
    expect(await create({ libraryItemId: item('Fixture Podcast').id, episodeId: episode('Episode Two'), currentTime: 15, duration: 60 })).toBe(0.25)
    // Unchanged from legacy: a sent value wins, finished is 1, no position or no duration is 0.
    expect(await create({ currentTime: 500, duration: 1000, progress: 0.3 })).toBe(0.3)
    expect(await create({ currentTime: 500, duration: 1000, progress: 0 })).toBe(0)
    expect(await create({ currentTime: 500, duration: 1000, isFinished: true })).toBe(1)
    expect(await create({ currentTime: 500 })).toBe(0)
    expect(await create({ duration: 1000 })).toBe(0)
  })

  test('an episode progress keeps the podcast id; a finished payload gets finishedAt and progress 1', async () => {
    const { deps, user, item, episode } = await setup()
    const admin = await user('admin')
    const ep2 = episode('Episode Two')
    const res = await createUpdateMediaProgress(deps.db, admin, { libraryItemId: item('Fixture Podcast').id, episodeId: ep2, isFinished: true, progress: 0.1 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    expect(res.mediaProgress).toMatchObject({ mediaItemId: ep2, mediaItemType: 'podcastEpisode', isFinished: true, extraData: { progress: 1 } })
    expect(res.mediaProgress.podcastId).toBeString()
    expect(res.mediaProgress.finishedAt).toBeInstanceOf(Date)
  })

  test('updates the existing row; changing currentTime of a finished item below the threshold un-finishes it', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo') // user's progress: finished, currentTime 3, duration 4
    const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, duration: 4, currentTime: 1, progress: 0.25, markAsFinishedTimeRemaining: 1 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    expect(res.mediaProgress).toMatchObject({ currentTime: 1, isFinished: false, finishedAt: null, extraData: { progress: 0.25 } })
  })

  test('isFinished false without a currentTime resets a finished item to 0 (the web clients send only isFinished)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo').id
    for (const payload of [{}, { currentTime: null }, { currentTime: 'abc' }]) {
      await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo, isFinished: true, currentTime: 95, duration: 100 })
      const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo, isFinished: false, ...payload })
      if (!('mediaProgress' in res)) throw new Error('expected a progress')
      expect(res.mediaProgress).toMatchObject({ currentTime: 0, isFinished: false, finishedAt: null, extraData: { progress: 0 } })
    }
  })

  test('isFinished false with a currentTime un-finishes at that position (upstream #5844)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo').id
    const send = async (payload: Record<string, unknown>) => {
      const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo, ...payload })
      if (!('mediaProgress' in res)) throw new Error('expected a progress')
      return res.mediaProgress
    }
    expect(await send({ isFinished: false, currentTime: 1200, duration: 4800 })).toMatchObject({ currentTime: 1200, isFinished: false, finishedAt: null, extraData: { progress: 0.25 } })
    // Past the finish threshold (default: under 10 s left) the explicit false wins for this request only.
    expect(await send({ isFinished: true, hideFromContinueListening: true })).toMatchObject({ isFinished: true, extraData: { progress: 1 } })
    expect(await send({ isFinished: false, currentTime: 4799 })).toMatchObject({ currentTime: 4799, isFinished: false, finishedAt: null })
    expect(await send({ currentTime: 4799.5 })).toMatchObject({ isFinished: true, extraData: { progress: 1 } })
    // The stored position sent again still un-hides the item, as legacy's reset does.
    await send({ hideFromContinueListening: true })
    expect(await send({ isFinished: false, currentTime: 4799.5 })).toMatchObject({ currentTime: 4799.5, isFinished: false, hideFromContinueListening: false })
    // Not an un-finish: a client that always sends isFinished false still finishes the item at its end.
    await send({ currentTime: 100 })
    expect(await send({ isFinished: false, currentTime: 4799 })).toMatchObject({ isFinished: true, extraData: { progress: 1 } })
  })

  test('a finish threshold of 100 % finishes at the end, any other one from exactly that percentage (upstream #5844)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const finished = async (currentTime: number, markAsFinishedPercentComplete: number) => {
      const base = { libraryItemId: item('Book 1').id, duration: 1000 }
      await createUpdateMediaProgress(deps.db, u, { ...base, isFinished: false })
      await createUpdateMediaProgress(deps.db, u, { ...base, currentTime: 1 })
      const res = await createUpdateMediaProgress(deps.db, u, { ...base, currentTime, markAsFinishedPercentComplete })
      return 'mediaProgress' in res && res.mediaProgress.isFinished
    }
    expect(await finished(1000, 100)).toBe(true)
    expect(await finished(999, 100)).toBe(false)
    expect(await finished(900, 90)).toBe(true)
    expect(await finished(899, 90)).toBe(false)
  })

  test('a changed currentTime without a progress updates the percentage (upstream #5468)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const send = async (payload: Record<string, unknown>) => {
      const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: item('Book 1').id, ...payload })
      if (!('mediaProgress' in res)) throw new Error('expected a progress')
      return res.mediaProgress.extraData!.progress
    }
    expect(await send({ currentTime: 150, duration: 1000, progress: 0.15 })).toBe(0.15)
    expect(await send({ currentTime: 700 })).toBe(0.7)
    expect(await send({ currentTime: 700, duration: 1400 })).toBe(0.7) // the position did not change
    expect(await send({ currentTime: 350, duration: 1000, isFinished: false })).toBe(0.35) // legacy ignores a progress next to isFinished
    // Unchanged from legacy: the client's own value wins; without a position, or with a bad one, the percentage stays.
    expect(await send({ currentTime: 400, progress: 0.5 })).toBe(0.5)
    expect(await send({ ebookLocation: '3', ebookProgress: 0.9 })).toBe(0.5)
    expect(await send({ progress: null })).toBe(0.5) // null counts as not sent
    expect(await send({ currentTime: null })).toBe(0.5)
    expect(await send({ currentTime: 500, duration: 0 })).toBe(0.5) // duration unknown
    expect(await send({ currentTime: 600, duration: 1000, progress: null })).toBe(0.6)
    // A finished item stays at 1 while it stays finished, and gets the position's percentage when moved back.
    expect(await send({ currentTime: 995, duration: 1000 })).toBe(1)
    expect(await send({ currentTime: 996 })).toBe(1)
    expect(await send({ currentTime: 250 })).toBe(0.25)
  })

  test('a payload that changes nothing leaves updatedAt alone (Sequelize save skips)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo')
    const before = (await findMediaProgress(deps.db, u.id, solo.mediaId))!
    const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, currentTime: before.currentTime, duration: before.duration })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    expect(res.mediaProgress.updatedAt).toEqual(before.updatedAt)
  })

  test('lastUpdate overrides updatedAt (local sync)', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: item('Book 1').id, currentTime: 1, lastUpdate: 1_700_000_000_000, markAsFinishedTimeRemaining: 0 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    expect(res.mediaProgress.updatedAt.valueOf()).toBe(1_700_000_000_000)
  })

  test('a new row takes updatedAt from a valid lastUpdate, else the request time (upstream #5701)', async () => {
    const { deps, user, item } = await setup()
    const admin = await user('admin')
    const create = async (title: string, payload: Record<string, unknown>) => {
      const { id, mediaId } = item(title)
      await createUpdateMediaProgress(deps.db, admin, { libraryItemId: id, currentTime: 1, ...payload })
      return (await findMediaProgress(deps.db, admin.id, mediaId))!
    }
    const before = Date.now()
    const synced = await create('Book 1', { lastUpdate: 1_700_000_000_000 })
    expect(synced.updatedAt.valueOf()).toBe(1_700_000_000_000)
    expect(synced.createdAt.valueOf()).toBeGreaterThanOrEqual(before)
    expect((await create('Book Solo', {})).updatedAt.valueOf()).toBeGreaterThanOrEqual(before)
    expect((await create('Ebook Only', { lastUpdate: 'not-a-date' })).updatedAt.valueOf()).toBeGreaterThanOrEqual(before)
  })

  // P2-R20: legacy's `set(payload)` writes any column a client body names (mass assignment); only the progress fields are written.
  const forged = { id: crypto.randomUUID(), userId: crypto.randomUUID(), mediaItemId: crypto.randomUUID(), mediaItemType: 'podcastEpisode', podcastId: crypto.randomUUID(), extraData: { forged: true }, createdAt: 1_000_000_000_000 }

  test('create ignores id, userId, mediaItemId, mediaItemType, podcastId, extraData and createdAt from the body', async () => {
    const { deps, user, item } = await setup()
    const admin = await user('admin')
    const book1 = item('Book 1')
    const before = Date.now()
    const res = await createUpdateMediaProgress(deps.db, admin, { ...forged, libraryItemId: book1.id, currentTime: 1, progress: 0.5 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    const row = (await findMediaProgress(deps.db, admin.id, book1.mediaId))!
    expect(row).toMatchObject({ userId: admin.id, mediaItemId: book1.mediaId, mediaItemType: 'book', podcastId: null })
    expect(row.extraData).toEqual({ libraryItemId: book1.id, progress: 0.5 })
    expect(row.id).not.toBe(forged.id)
    expect(row.createdAt.valueOf()).toBeGreaterThanOrEqual(before - 1000)
  })

  test('update ignores id, userId, mediaItemId, mediaItemType, podcastId, extraData and createdAt from the body', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo')
    const before = (await findMediaProgress(deps.db, u.id, solo.mediaId))!
    const res = await createUpdateMediaProgress(deps.db, u, { ...forged, libraryItemId: solo.id, currentTime: 1, duration: 4, markAsFinishedTimeRemaining: 1 })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    const after = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.id, before.id)))[0]!
    expect(after).toMatchObject({ id: before.id, userId: u.id, mediaItemId: solo.mediaId, mediaItemType: 'book', podcastId: before.podcastId, createdAt: before.createdAt, currentTime: 1 })
    expect(after.extraData).not.toHaveProperty('forged')
  })

  test('legacy errors: unknown item 404, not a book 400, hidden item 403, unknown episode 404, episode of another item 400', async () => {
    const { deps, user, item, episode } = await setup()
    const admin = await user('admin')
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: crypto.randomUUID() })).toEqual({ error: 'Library item not found', statusCode: 404 })
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: item('Fixture Podcast').id })).toEqual({ error: 'Library item is not a book', statusCode: 400 })
    expect(await createUpdateMediaProgress(deps.db, await user('tagged'), { libraryItemId: item('Book 1').id })).toEqual({ error: 'User does not have access to this library item', statusCode: 403 })
    expect(await createUpdateMediaProgress(deps.db, admin, { episodeId: crypto.randomUUID() })).toEqual({ error: 'Episode not found', statusCode: 404 })
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: item('Book 1').id, episodeId: episode('Episode One') })).toEqual({ error: 'Episode does not belong to library item', statusCode: 400 })
    expect(await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, admin.id))).toEqual([])
  })

  test('Sequelize set(): string and 0/1 booleans are sanitized, an equal finishedAt is no change', async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const solo = item('Book Solo') // finished
    const before = (await findMediaProgress(deps.db, u.id, solo.mediaId))!
    const res = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, hideFromContinueListening: 'true', isFinished: 1, finishedAt: before.finishedAt!.valueOf() })
    if (!('mediaProgress' in res)) throw new Error('expected a progress')
    expect(res.mediaProgress).toMatchObject({ hideFromContinueListening: true, isFinished: true, finishedAt: before.finishedAt })
    const res2 = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, hideFromContinueListening: 'false' })
    if (!('mediaProgress' in res2)) throw new Error('expected a progress')
    expect(res2.mediaProgress.hideFromContinueListening).toBe(false)
    // lodash isEqual(0, -0): a -0 currentTime on a row at 0 is no change, so a finished row stays finished.
    await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, currentTime: 0, hideFromContinueListening: true })
    const res3 = await createUpdateMediaProgress(deps.db, u, { libraryItemId: solo.id, currentTime: -0 })
    if (!('mediaProgress' in res3)) throw new Error('expected a progress')
    expect(res3.mediaProgress).toMatchObject({ isFinished: true, hideFromContinueListening: true })
  })

  test('ids that are not a string or number find nothing; a book item without its book row is refused (porting/users-auth.md)', async () => {
    const { deps, user, item } = await setup()
    const admin = await user('admin')
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: { id: 1 } })).toEqual({ error: 'Library item not found', statusCode: 404 })
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: [1] })).toEqual({ error: 'Library item not found', statusCode: 404 })
    expect(await createUpdateMediaProgress(deps.db, admin, { episodeId: {} })).toEqual({ error: 'Episode not found', statusCode: 404 })
    const book1 = item('Book 1')
    deps.sqlite.run('PRAGMA foreign_keys = OFF')
    deps.sqlite.run('DELETE FROM books WHERE id = ?', [book1.mediaId])
    expect(await createUpdateMediaProgress(deps.db, admin, { libraryItemId: book1.id })).toEqual({ error: 'User does not have access to this library item', statusCode: 403 })
    expect(await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, admin.id))).toEqual([])
  })

  test("an invalid finishedAt is stored as legacy stores it, the text 'Invalid date' (P2-R32)", async () => {
    const { deps, user, item } = await setup()
    const u = await user('user')
    const raw = (mediaItemId: string) => deps.sqlite.query<{ finishedAt: unknown }, [string, string]>('SELECT finishedAt FROM mediaProgresses WHERE userId = ? AND mediaItemId = ?').get(u.id, mediaItemId)!.finishedAt
    const book1 = item('Book 1')
    expect('mediaProgress' in (await createUpdateMediaProgress(deps.db, u, { libraryItemId: book1.id, isFinished: true, finishedAt: 'garbage' }))).toBe(true)
    expect(raw(book1.mediaId)).toBe('Invalid date')
    const ebook = item('Ebook Only') // no row yet: the create path
    expect('mediaProgress' in (await createUpdateMediaProgress(deps.db, u, { libraryItemId: ebook.id, isFinished: true, finishedAt: 'garbage' }))).toBe(true)
    expect(raw(ebook.mediaId)).toBe('Invalid date')
  })
})
