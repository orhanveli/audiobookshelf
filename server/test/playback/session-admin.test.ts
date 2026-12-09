import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { eq } from 'drizzle-orm'
import { mediaProgresses, playbackSessions } from '../../src/db/schema'
import { isUUID } from '../../src/lib/legacy-utils'
import { listSessions } from '../../src/services/playback/session-admin'
import { BASE, FIXTURE_DB, login, logPrefix, logs, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const fixture = new Database(FIXTURE_DB, { readonly: true })
const userId = fixture.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
const sessionIds = fixture.query<{ id: string }, []>('SELECT id FROM playbackSessions ORDER BY rowid').all().map((r) => r.id)
const itemOf = (title: string) => fixture.query<{ id: string; mediaId: string }, [string]>('SELECT li.id, li.mediaId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!
const solo = itemOf('Book Solo')
const book1 = itemOf('Book 1')
const podcastItem = fixture.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN podcasts p ON p.id = li.mediaId").get()!.id
const episodeId = fixture.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
fixture.close()

const startBody = { supportedMimeTypes: ['audio/mp4'], deviceInfo: { deviceId: 'admin-test-device' } }
const localSession = { id: 'play_local_unit_1', libraryItemId: book1.id, mediaType: 'book', playMethod: 3, timeListening: 30, currentTime: 2, startedAt: Date.now() - 60_000, updatedAt: Date.now(), deviceInfo: { deviceId: 'local-unit-device' } }

type LocalAll = { results: Array<{ id: unknown; success: boolean; progressSynced?: boolean; error?: string }> }
const notFound = (id: unknown) => ({ id, success: false, error: 'Media item not found' })
const tokenFor = async (app: Parameters<typeof post>[0], username: string, password: string) =>
  ({ authorization: `Bearer ${((await (await post(app, '/login', { username, password }, { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken}` })

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const tokenOf = async (name: 'root' | 'admin' | 'user') => ((await (await login(app, name, { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken
  const auth = { root: { authorization: `Bearer ${await tokenOf('root')}` }, admin: { authorization: `Bearer ${await tokenOf('admin')}` }, user: { authorization: `Bearer ${await tokenOf('user')}` } }
  const get = (path: string, as: keyof typeof auth) => app.request(`${BASE}${path}`, { headers: auth[as] })
  const service = deps.areas.playback.playbackSessions
  return { app, deps, calls, auth, get, service }
}

describe('route order (legacy ApiRouter)', () => {
  test('POST /session/local and /session/local-all are not taken by /session/:id', async () => {
    const { app, auth } = await setup()
    // `/session/:id/...` would answer 404 (no open session "local"); the local route answers legacy's 500 text for an unknown item.
    const res = await post(app, '/api/session/local', { id: 'x', libraryItemId: crypto.randomUUID() }, auth.user)
    expect([res.status, await res.text()]).toEqual([500, 'Media item not found'])
    expect(await (await post(app, '/api/session/local-all', {}, auth.user)).json()).toEqual({ results: [] })
  })

  test('GET /sessions/open is not DELETE /sessions/:id, and /users/online answers before any /users/:id', async () => {
    const { get } = await setup()
    expect(await (await get('/api/sessions/open', 'admin')).json()).toEqual({ sessions: [], shareSessions: [] })
    expect(await (await get('/api/users/online', 'admin')).json()).toEqual({ usersOnline: [], openSessions: [] })
  })
})

describe('GET /sessions (legacy getAllWithUserData)', () => {
  test('invalid query values fall back with legacy warnings', async () => {
    const { deps } = await setup()
    const res = await listSessions(deps.db, { user: 'nope', sort: 'bogus', itemsPerPage: '0', page: '-1' })
    expect([res.total, res.numPages, res.page, res.itemsPerPage, 'userId' in res]).toEqual([3, 1, 0, 10, false])
    const warnings = logs.warn.mock.calls.map((c) => c[1])
    expect(warnings).toEqual([
      '[SessionController] Invalid "user" query string "nope"',
      '[SessionController] Invalid "sort" query string "bogus" (Must be one of "displayTitle|duration|playMethod|startTime|currentTime|timeListening|updatedAt|createdAt")',
      '[SessionController] Invalid "page" query string "-1"'
    ]) // itemsPerPage=0 becomes 10 through `|| 10`, before the < 1 check
  })

  test('a session whose user exists is the whole old object plus user; one without a user is toJSON', async () => {
    const { deps } = await setup()
    await deps.db.update(playbackSessions).set({ userId: null }).where(eq(playbackSessions.id, sessionIds[0]!))
    const { sessions } = await listSessions(deps.db, { sort: 'createdAt' })
    const [orphan, owned] = sessions as Array<Record<string, unknown>>
    expect(Object.keys(owned!).slice(-7)).toEqual(['lastSave', 'audioTracks', 'stream', 'shareSessionId', 'mediaItemShareId', 'coverAspectRatio', 'user'])
    expect(owned!.user).toEqual({ id: userId, username: 'user' })
    expect(Object.keys(orphan!).at(-1)).toBe('updatedAt')
    expect(orphan!.user).toBeUndefined()
  })

  test('pages and sorts', async () => {
    const { deps } = await setup()
    const res = await listSessions(deps.db, { user: userId, sort: 'timeListening', desc: '1', itemsPerPage: '2', page: '1' })
    expect(res).toMatchObject({ total: 3, numPages: 2, page: 1, itemsPerPage: 2, userId })
    expect(res.sessions.map((s) => s.timeListening)).toEqual([4])
  })
})

describe('deleting sessions', () => {
  test('DELETE /sessions/:id of an open session closes it too', async () => {
    const { app, auth, deps, service } = await setup()
    const { id } = (await (await post(app, `/api/items/${solo.id}/play`, startBody, auth.user)).json()) as { id: string }
    service.getSession(id)!.timeListening = 10
    await service.saveSession(service.getSession(id)!)
    expect((await app.request(`${BASE}/api/sessions/${id}`, { method: 'DELETE', headers: auth.root })).status).toBe(200)
    expect(service.getSession(id)).toBeUndefined()
    expect(await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, id))).toEqual([])
  })

  test('batch delete closes open sessions and logs the count', async () => {
    const { app, auth, deps, service } = await setup()
    const { id } = (await (await post(app, `/api/items/${solo.id}/play`, startBody, auth.user)).json()) as { id: string }
    const res = await post(app, '/api/sessions/batch/delete', { sessions: [id, sessionIds[0]] }, auth.admin)
    expect(res.status).toBe(200)
    expect(service.getSession(id)).toBeUndefined()
    expect(await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!))).toEqual([])
    expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), '[SessionController] 1 playback sessions removed by "admin"')
  })
})

describe('local session sync (legacy syncLocalSession)', () => {
  test('a play_local_ id maps to one uuid across requests; progress sync emits user_item_progress_updated', async () => {
    const { app, auth, deps, calls } = await setup()
    const first = (await (await post(app, '/api/session/local-all', { sessions: [localSession] }, auth.user)).json()) as { results: Array<{ id: string; success: boolean; progressSynced: boolean }> }
    const [result] = first.results
    expect(result).toMatchObject({ success: true, progressSynced: true })
    expect(isUUID(result!.id)).toBe(true)
    const second = (await (await post(app, '/api/session/local-all', { sessions: [{ ...localSession, timeListening: 40, updatedAt: Date.now() + 1000 }] }, auth.user)).json()) as typeof first
    expect(second.results[0]!.id).toBe(result!.id)
    const [row] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, result!.id))
    expect(row).toMatchObject({ timeListening: 40, userId, mediaItemId: book1.mediaId, displayTitle: 'Book 1' })
    const emits = calls.filter((c) => c.port === 'realtime' && c.method === 'clientEmitter').map((c) => c.args)
    expect(emits).toHaveLength(2)
    expect(emits[0]!.slice(0, 2)).toEqual([userId, 'user_item_progress_updated'])
  })

  test('a progress updated after the session is left alone (progressSynced false, no event)', async () => {
    const { app, auth, deps, calls } = await setup()
    const before = (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, book1.mediaId)))[0]!
    const res = (await (await post(app, '/api/session/local-all', { sessions: [{ ...localSession, updatedAt: before.updatedAt.valueOf() - 1000 }] }, auth.user)).json()) as { results: Array<{ progressSynced: boolean }> }
    expect(res.results[0]!.progressSynced).toBe(false)
    expect((await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.id, before.id)))[0]).toEqual(before)
    expect(calls.filter((c) => c.method === 'clientEmitter')).toEqual([])
  })

  // P2-R24 / Important 1: legacy writes another user's stored session (deviations row).
  test("a session uuid owned by another user is not written: failed result, row and progress unchanged, no event", async () => {
    const { app, auth, deps, calls } = await setup()
    const [before] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!))
    const progressBefore = await deps.db.select().from(mediaProgresses)
    const body = { ...localSession, id: sessionIds[0], timeListening: 99, currentTime: 3 }
    expect(((await (await post(app, '/api/session/local-all', { sessions: [body] }, auth.admin)).json()) as LocalAll).results).toEqual([notFound(sessionIds[0])])
    const res = await post(app, '/api/session/local', body, auth.admin)
    expect([res.status, await res.text()]).toEqual([500, 'Media item not found'])
    expect((await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!)))[0]).toEqual(before)
    expect(await deps.db.select().from(mediaProgresses)).toEqual(progressBefore)
    expect(calls.filter((c) => c.method === 'clientEmitter')).toEqual([])
  })

  test('play_local_ ids are mapped per user: the same id from another user is a new session of their own', async () => {
    const { app, auth, deps } = await setup()
    const mine = ((await (await post(app, '/api/session/local-all', { sessions: [localSession] }, auth.user)).json()) as LocalAll).results[0]!
    const [userRow] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, mine.id as string))
    const theirs = ((await (await post(app, '/api/session/local-all', { sessions: [{ ...localSession, timeListening: 77 }] }, auth.admin)).json()) as LocalAll).results[0]!
    expect(theirs.success).toBe(true)
    expect(theirs.id).not.toBe(mine.id)
    expect((await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, mine.id as string)))[0]).toEqual(userRow)
    expect((await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, theirs.id as string)))[0]).toMatchObject({ timeListening: 77 })
  })

  // P2-R24 / Important 2: legacy stores a session (title, author, metadata) for an item the user cannot access.
  test('tagged (Book 1 has a denied tag) and restricted (podcast library not accessible): not stored, Media item not found', async () => {
    const { app, deps } = await setup()
    const before = await deps.db.select().from(playbackSessions)
    const tagged = await tokenFor(app, 'tagged', 'contract-tagged-pw')
    const restricted = await tokenFor(app, 'restricted', 'contract-restricted-pw')
    const ep = { ...localSession, id: 'play_local_unit_ep', libraryItemId: podcastItem, episodeId, mediaType: 'podcast' }
    expect(((await (await post(app, '/api/session/local-all', { sessions: [localSession] }, tagged)).json()) as LocalAll).results).toEqual([notFound(localSession.id)])
    expect(((await (await post(app, '/api/session/local-all', { sessions: [ep] }, restricted)).json()) as LocalAll).results).toEqual([notFound(ep.id)])
    const res = await post(app, '/api/session/local', localSession, tagged)
    expect([res.status, await res.text()]).toEqual([500, 'Media item not found'])
    expect(await deps.db.select().from(playbackSessions)).toEqual(before)
  })

  test('explicit content: restricted (no explicit access) syncing Book Solo (explicit, untagged, in Books) is not stored', async () => {
    const { app, deps } = await setup()
    const before = await deps.db.select().from(playbackSessions)
    const restricted = await tokenFor(app, 'restricted', 'contract-restricted-pw')
    const explicit = { ...localSession, id: 'play_local_unit_x', libraryItemId: solo.id }
    expect(((await (await post(app, '/api/session/local-all', { sessions: [explicit] }, restricted)).json()) as LocalAll).results).toEqual([notFound(explicit.id)])
    expect(await deps.db.select().from(playbackSessions)).toEqual(before)
  })

  test('update path: a session sent without updatedAt keeps the stored updatedAt (Sequelize drops undefined, silent)', async () => {
    const { app, auth, deps } = await setup()
    const [before] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!))
    const { updatedAt: _omit, ...noUpdatedAt } = localSession
    const res = await post(app, '/api/session/local', { ...noUpdatedAt, id: sessionIds[0], timeListening: 12 }, auth.user)
    expect(res.status).toBe(200)
    const [after] = await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!))
    expect(after!.timeListening).toBe(12)
    expect(after!.updatedAt).toEqual(before!.updatedAt)
  })

  test('a non-string session id fails as a 500 (legacy throws on startsWith and the unhandled rejection exits the process)', async () => {
    const { app, auth, deps } = await setup()
    const before = await deps.db.select().from(playbackSessions)
    expect((await post(app, '/api/session/local', { ...localSession, id: 5 }, auth.user)).status).toBe(500)
    expect((await post(app, '/api/session/local-all', { sessions: [{ ...localSession, id: { x: 1 } }] }, auth.user)).status).toBe(500)
    expect(await deps.db.select().from(playbackSessions)).toEqual(before)
  })
})

test('DELETE /sessions/:id as the owner with the delete permission (non-admin branch)', async () => {
  const { app, auth, deps } = await setup()
  deps.sqlite.run(`UPDATE users SET permissions = json_set(permissions, '$.delete', json('true')) WHERE id = ?`, [userId])
  expect((await app.request(`${BASE}/api/sessions/${sessionIds[0]}`, { method: 'DELETE', headers: auth.user })).status).toBe(200)
  expect(await deps.db.select().from(playbackSessions).where(eq(playbackSessions.id, sessionIds[0]!))).toEqual([])
})
