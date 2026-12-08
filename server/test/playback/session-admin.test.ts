import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { eq } from 'drizzle-orm'
import { mediaProgresses, playbackSessions } from '../../src/db/schema'
import { isUUID, listSessions } from '../../src/services/playback/session-admin'
import { BASE, FIXTURE_DB, login, logPrefix, logs, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const fixture = new Database(FIXTURE_DB, { readonly: true })
const userId = fixture.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
const sessionIds = fixture.query<{ id: string }, []>('SELECT id FROM playbackSessions ORDER BY rowid').all().map((r) => r.id)
const itemOf = (title: string) => fixture.query<{ id: string; mediaId: string }, [string]>('SELECT li.id, li.mediaId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!
const solo = itemOf('Book Solo')
const book1 = itemOf('Book 1')
fixture.close()

const startBody = { supportedMimeTypes: ['audio/mp4'], deviceInfo: { deviceId: 'admin-test-device' } }
const localSession = { id: 'play_local_unit_1', libraryItemId: book1.id, mediaType: 'book', playMethod: 3, timeListening: 30, currentTime: 2, startedAt: Date.now() - 60_000, updatedAt: Date.now(), deviceInfo: { deviceId: 'local-unit-device' } }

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
})

test('isUUID is uuid@8.3.2 validate: versions 1-5 and the nil uuid', () => {
  expect(isUUID('00000000-0000-4000-8000-000000000000')).toBe(true)
  expect(isUUID('00000000-0000-0000-0000-000000000000')).toBe(true)
  expect(isUUID('00000000-0000-6000-8000-000000000000')).toBe(false)
  expect(isUUID(['00000000-0000-4000-8000-000000000000'])).toBe(false)
})
