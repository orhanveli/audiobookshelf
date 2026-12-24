import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { eq } from 'drizzle-orm'
import { devices, mediaProgresses, playbackSessions, users } from '../../src/db/schema'
import { BASE, FIXTURE_DB, login, logPrefix, logs, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const fixture = new Database(FIXTURE_DB, { readonly: true })
const itemOf = (title: string) => fixture.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const solo = itemOf('Book Solo')
const userId = fixture.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
const fixtureDevice = fixture.query<{ id: string; deviceId: string }, []>('SELECT id, deviceId FROM devices').get()!
fixture.close()

const play = { supportedMimeTypes: ['audio/mp4'], mediaPlayer: 'html5', deviceInfo: { deviceId: fixtureDevice.deviceId, clientVersion: '2.39.0' } }

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const token = ((await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken
  const auth = { authorization: `Bearer ${token}` }
  const start = async (body: unknown = play) => (await (await post(app, `/api/items/${solo}/play`, body, auth)).json()) as { id: string; deviceInfo: { id: string } }
  const realtime = (method: string) => calls.filter((c) => c.port === 'realtime' && c.method === method).map((c) => c.args)
  const sessionRows = () => deps.db.select().from(playbackSessions)
  return { app, deps, calls, auth, start, realtime, sessionRows }
}

describe('PlaybackSessionService (legacy PlaybackSessionManager)', () => {
  test('start reuses the device row found by deviceId and tells admins (user_stream_update)', async () => {
    const { deps, start, realtime } = await setup()
    const session = await start()
    expect(session.deviceInfo.id).toBe(fixtureDevice.id)
    expect(await deps.db.select().from(devices)).toHaveLength(1)
    const [[event, payload]] = realtime('adminEmitter') as [[string, { id: string; session: { id: string; libraryItem: null } }]]
    expect(event).toBe('user_stream_update')
    expect(payload).toMatchObject({ id: userId, username: 'user', type: 'user', session: { id: session.id, libraryItem: null } })
  })

  test('a new deviceId creates a device row', async () => {
    const { deps, start } = await setup()
    const session = await start({ ...play, deviceInfo: { deviceId: 'another-device', model: 'Pixel', sdkVersion: 34 } })
    const [row] = await deps.db.select().from(devices).where(eq(devices.id, session.deviceInfo.id))
    expect(row).toMatchObject({ deviceId: 'another-device', clientName: 'Abs Android', deviceName: 'Unknown Pixel', deviceVersion: '34', userId, extraData: { model: 'Pixel' } })
  })

  test('GET /session/:id gives the item only while the user may open it (legacy never checks)', async () => {
    const { app, deps, auth, start } = await setup()
    const { id } = await start()
    const get = async () => (await (await app.request(`${BASE}/api/session/${id}`, { headers: auth })).json()) as { id: string; libraryItem: { id: string } | null }
    const before = await get()
    expect(before.libraryItem!.id).toBe(solo)
    const user = (await deps.db.select().from(users).where(eq(users.id, userId)))[0]!
    await deps.db.update(users).set({ permissions: { ...user.permissions!, accessExplicitContent: false } }).where(eq(users.id, userId)) // Book Solo is explicit
    expect(await get()).toEqual({ ...before, libraryItem: null }) // the user's own session stays
  })

  test('sync saves the session and emits user_item_progress_updated to the user', async () => {
    const { app, auth, start, realtime, sessionRows } = await setup()
    const { id } = await start()
    const res = await post(app, `/api/session/${id}/sync`, { currentTime: 2, timeListened: 5 }, auth)
    expect(res.status).toBe(200)
    const [[to, event, payload]] = realtime('clientEmitter') as [[string, string, { sessionId: string; deviceDescription: string; data: { currentTime: number } }]]
    expect([to, event]).toEqual([userId, 'user_item_progress_updated'])
    // The request sent no model and no user agent: legacy's DeviceInfo.update cleared the stored model, so no description parts.
    expect(payload).toMatchObject({ sessionId: id, deviceDescription: 'null null / null', data: { currentTime: 2 } })
    expect((await sessionRows()).find((r) => r.id === id)).toMatchObject({ timeListening: 5, currentTime: 2 })
  })

  test("sync keeps the session's own duration, the client's is used only without one (upstream #5471)", async () => {
    const { app, deps, auth, start } = await setup()
    const { id } = await start()
    const session = deps.areas.playback.playbackSessions.getSession(id)!
    const sync = async (body: unknown) => {
      expect((await post(app, `/api/session/${id}/sync`, body, auth)).status).toBe(200)
      return (await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.mediaItemId, session.bookId!)))[0]!
    }
    session.duration = 1000
    expect(await sync({ currentTime: 100, timeListened: 5, duration: 100 })).toMatchObject({ duration: 1000, currentTime: 100, isFinished: false, extraData: { progress: 0.1 } })
    expect(await sync({ currentTime: 200, timeListened: 5 })).toMatchObject({ duration: 1000, currentTime: 200, isFinished: false })
    session.duration = 0
    expect(await sync({ currentTime: 300, timeListened: 5, duration: 2000 })).toMatchObject({ duration: 2000, currentTime: 300, isFinished: false, extraData: { progress: 0.15 } })
  })

  test('close emits user_stream_update to admins and user_session_closed to the owner, then forgets the session', async () => {
    const { app, auth, start, realtime } = await setup()
    const { id } = await start()
    expect((await post(app, `/api/session/${id}/close`, undefined, auth)).status).toBe(200)
    expect(realtime('adminEmitter').map(([event]) => event)).toEqual(['user_stream_update', 'user_stream_update'])
    expect(realtime('clientEmitter')).toEqual([[userId, 'user_session_closed', id]])
    expect((await app.request(`${BASE}/api/session/${id}`, { headers: auth })).status).toBe(404)
  })

  test('a session with no listening time is not saved', async () => {
    const { app, auth, start, sessionRows } = await setup()
    const before = (await sessionRows()).length
    const { id } = await start()
    await post(app, `/api/session/${id}/sync`, { currentTime: 1 }, auth)
    await post(app, `/api/session/${id}/close`, { currentTime: 1, timeListened: 0 }, auth)
    expect(await sessionRows()).toHaveLength(before)
  })

  test('two concurrent starts on one device leave one open session (legacy: no await between the filter and the push)', async () => {
    const { deps } = await setup()
    const service = deps.areas.playback.playbackSessions
    const user = (await deps.users.getById(userId))!
    const item = (await deps.libraryItems.getExpandedById(solo))!
    const deviceInfo = await service.getDeviceInfo({ ip: null, userAgent: undefined }, play.deviceInfo, userId)
    await Promise.all([service.startSession(user, deviceInfo, item, null, play), service.startSession(user, deviceInfo, item, null, play)])
    expect(deps.areas.playback.playbackSessions.sessions.filter((s) => s.userId === userId)).toHaveLength(1)
  })

  test('track of a session whose owner was deleted: 404 (legacy exits the process, P2-R22/P2-R26)', async () => {
    const { app, deps, start } = await setup()
    const { id } = await start()
    deps.sqlite.run('PRAGMA foreign_keys = OFF')
    deps.sqlite.run('DELETE FROM users WHERE id = ?', [userId])
    const res = await app.request(`${BASE}/public/session/${id}/track/1`)
    expect(res.status).toBe(404)
  })

  test("a deviceId owned by another user is not re-owned: the caller gets its own device row (P2-R22)", async () => {
    const { app, deps } = await setup()
    const before = (await deps.db.select().from(devices).where(eq(devices.id, fixtureDevice.id)))[0]!
    const token = ((await (await login(app, 'admin', { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken
    const session = (await (await post(app, `/api/items/${solo}/play`, play, { authorization: `Bearer ${token}` })).json()) as { deviceInfo: { id: string; deviceId: string } }
    expect(session.deviceInfo.id).not.toBe(fixtureDevice.id)
    expect(session.deviceInfo.deviceId).toBe(fixtureDevice.deviceId)
    expect((await deps.db.select().from(devices).where(eq(devices.id, fixtureDevice.id)))[0]).toEqual(before)
    expect(await deps.db.select().from(devices)).toHaveLength(2)
  })

  test('local-all on a book without progress: every queued session updates the progress, stamped with its own time (upstream #5701)', async () => {
    const { app, deps, auth } = await setup()
    await deps.db.delete(mediaProgresses)
    const local = (currentTime: number, updatedAt: number) => ({ id: crypto.randomUUID(), libraryItemId: solo, mediaType: 'book', timeListening: 30, currentTime, startedAt: updatedAt - 30_000, updatedAt })
    const res = await post(app, '/api/session/local-all', { deviceInfo: play.deviceInfo, sessions: [local(1, 1_700_000_000_000), local(2, 1_700_000_100_000)] }, auth)
    const { results } = (await res.json()) as { results: Array<{ progressSynced: boolean }> }
    expect(results.map((r) => r.progressSynced)).toEqual([true, true])
    const rows = await deps.db.select().from(mediaProgresses)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ currentTime: 2, updatedAt: new Date(1_700_000_100_000) })
  })

  test('closeStaleOpenSessions drops sessions not updated for 36 hours', async () => {
    const { deps, start } = await setup()
    const service = deps.areas.playback.playbackSessions
    const { id } = await start()
    await service.closeStaleOpenSessions()
    expect(service.getSession(id)).toBeDefined()
    service.getSession(id)!.updatedAt = Date.now() - 37 * 3600 * 1000
    await service.closeStaleOpenSessions()
    expect(service.getSession(id)).toBeUndefined()
  })
})

describe('playback area init (legacy Database.cleanDatabase, P2-R11)', () => {
  test('removes sessions of 3 seconds or less with legacy\'s warning; longer ones stay', async () => {
    const { deps } = await makeApp()
    const now = new Date()
    const row = (id: string, timeListening: number) => ({ id, timeListening, mediaItemType: 'book', createdAt: now, updatedAt: now })
    await deps.db.insert(playbackSessions).values([row('short-a', 3), row('short-b', 0), row('long', 4)])
    const fixtureCount = (await deps.db.select().from(playbackSessions)).length - 3
    logs.warn.mockClear()
    await deps.areas.playback.init!()
    const ids = (await deps.db.select({ id: playbackSessions.id }).from(playbackSessions)).map((r) => r.id)
    expect(ids).toContain('long')
    expect(ids).not.toContain('short-a')
    expect(ids).not.toContain('short-b')
    expect(ids).toHaveLength(fixtureCount + 1) // the fixture's sessions last 4, 6 and 4 s
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), 'Removed 2 sessions that were 3 seconds or less')
  })
})
