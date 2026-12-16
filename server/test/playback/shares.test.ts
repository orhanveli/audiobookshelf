import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { dirname, join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { books, libraries, libraryItems, mediaItemShares, podcastEpisodes, users } from '../../src/db/schema'
import { BASE, FIXTURE_DB, login, makeApp, post, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'
import { ShareRegistry } from '../../src/services/share-registry'

useTempDir()
afterEach(() => setSystemTime())

const fixture = new Database(FIXTURE_DB, { readonly: true })
const solo = fixture.query<{ id: string; mediaId: string }, []>("SELECT li.id, li.mediaId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Book Solo'").get()!
const fixtureSlug = fixture.query<{ slug: string }, []>('SELECT slug FROM mediaItemShares').get()!.slug
fixture.close()
const SOLO_M4B = join(import.meta.dir, '../../../contract/fixtures/media/books/Author Two/Book Solo/book.m4b')

async function setup() {
  const { ports, calls } = recordingPorts()
  const { app, deps } = await makeApp({ ports })
  const admin = { authorization: `Bearer ${((await (await login(app, 'admin', { 'x-return-tokens': 'true' })).json()) as { user: { accessToken: string } }).user.accessToken}` }
  const share = async (body: Record<string, unknown>) => post(app, '/api/share/mediaitem', { slug: 'unit-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: solo.mediaId, ...body }, admin)
  const open = (slug: string, cookie?: string) => app.request(`${BASE}/public/share/${slug}`, { headers: cookie ? { cookie: `share_session_id=${cookie}` } : {} })
  const shareRow = async (slug: string) => (await deps.db.select().from(mediaItemShares).where(eq(mediaItemShares.slug, slug)))[0]
  const adminEvents = (event: string) => calls.filter((c) => c.port === 'realtime' && c.method === 'adminEmitter' && c.args[0] === event).map((c) => c.args[1])
  /** Merges `permissions` into the fixture admin's (who may access every library, tag and explicit item). */
  const limitAdmin = async (permissions: Record<string, unknown>) => {
    const [row] = await deps.db.select().from(users).where(eq(users.username, 'admin'))
    await deps.db.update(users).set({ permissions: { ...row!.permissions!, ...permissions } }).where(eq(users.id, row!.id))
  }
  return { app, deps, share, open, shareRow, adminEvents, limitAdmin }
}

describe('share expiry', () => {
  test('an expiring share removes itself and emits share_closed to admins', async () => {
    const { deps, share, open, shareRow, adminEvents } = await setup()
    const res = await share({ expiresAt: Date.now() + 150 })
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    expect(adminEvents('share_open')).toHaveLength(1)
    expect((await open('unit-share')).status).toBe(200)

    await Bun.sleep(400)
    expect(await shareRow('unit-share')).toBeUndefined()
    const [closed] = adminEvents('share_closed') as Array<Record<string, unknown>>
    expect(closed).toMatchObject({ id, slug: 'unit-share' })
    expect(Object.keys(closed!)).not.toContain('userId')
    expect(deps.shares.openSharePlaybackSessions).toEqual([]) // the share's session went with it
    expect([(await open('unit-share')).status]).toEqual([404])
  })

  test('opening an expired share removes it lazily: 404 with legacy text, row deleted, share_closed', async () => {
    const { deps, share, open, shareRow, adminEvents } = await setup()
    expect((await share({ expiresAt: Date.now() + 60 * 60 * 1000 })).status).toBe(201)
    setSystemTime(new Date(Date.now() + 2 * 60 * 60 * 1000)) // the timer has not fired yet
    const res = await open('unit-share')
    expect([res.status, await res.text()]).toEqual([404, 'Media item share not found'])
    expect(await shareRow('unit-share')).toBeUndefined()
    expect(adminEvents('share_closed')).toHaveLength(1)
    deps.shares.close()
  })
})

describe('share creation sanitizes like Sequelize', () => {
  test('isDownloadable "false" is stored as false and the download is refused (403)', async () => {
    const { app, share, open, shareRow } = await setup()
    expect((await share({ isDownloadable: 'false' })).status).toBe(201)
    expect((await shareRow('unit-share'))!.isDownloadable).toBe(false)
    const sid = ((await (await open('unit-share')).json()) as { playbackSession: { deviceInfo: { deviceId: string } } }).playbackSession.deviceInfo.deviceId
    const res = await app.request(`${BASE}/public/share/unit-share/download`, { headers: { cookie: `share_session_id=${sid}` } })
    expect([res.status, await res.text()]).toEqual([403, 'Download is not allowed for this item'])
  })

  test.each([[1, true], ['true', true], [0, false], ['false', false]] as const)('isDownloadable %p answers %p', async (sent, expected) => {
    const { share, shareRow } = await setup()
    const res = await share({ isDownloadable: sent })
    expect(((await res.json()) as { isDownloadable: unknown }).isDownloadable).toBe(expected)
    expect((await shareRow('unit-share'))!.isDownloadable).toBe(expected)
  })

  // P2-R33 (legacy security bug, fixed): legacy answers and keeps '0' (truthy) in memory, so it serves downloads until a restart.
  test("isDownloadable '0': answered as '0', stored as 0, and the download is refused at once and after a reload", async () => {
    const { app, deps, share, open, shareRow } = await setup()
    const res = await share({ isDownloadable: '0' })
    expect([res.status, ((await res.json()) as { isDownloadable: unknown }).isDownloadable]).toEqual([201, '0'])
    expect(deps.sqlite.query<{ v: unknown; t: string }, []>("SELECT isDownloadable AS v, typeof(isDownloadable) AS t FROM mediaItemShares WHERE slug = 'unit-share'").get()).toEqual({ v: 0, t: 'integer' })
    expect((await shareRow('unit-share'))!.isDownloadable).toBe(false)
    const download = async () => {
      const sid = ((await (await open('unit-share')).json()) as { playbackSession: { deviceInfo: { deviceId: string } } }).playbackSession.deviceInfo.deviceId
      return app.request(`${BASE}/public/share/unit-share/download`, { headers: { cookie: `share_session_id=${sid}` } })
    }
    expect((await download()).status).toBe(403)
    // A restart: a fresh registry loads the stored row.
    const reloaded = new ShareRegistry({ db: deps.db, ports: recordingPorts().ports })
    await reloaded.init()
    expect(reloaded.findBySlug('unit-share')!.isDownloadable).toBe(false)
    reloaded.close()
  })

  test('a past expiresAt is accepted (201, share_open), then the row is deleted and the slug answers 404', async () => {
    const { share, open, shareRow, adminEvents } = await setup()
    const res = await share({ expiresAt: Date.now() - 1000 })
    expect(res.status).toBe(201)
    expect(adminEvents('share_open')).toHaveLength(1)
    await Bun.sleep(20) // legacy destroys the row without awaiting it
    expect(await shareRow('unit-share')).toBeUndefined()
    expect((await open('unit-share')).status).toBe(404)
    expect(adminEvents('share_closed')).toEqual([]) // destroyed, never opened, so never closed
  })
})

test('a numeric-string expiresAt (Invalid Date) is created, stored as "Invalid date" and stays open for good, as in legacy', async () => {
  const { deps, share, open, adminEvents } = await setup()
  const res = await share({ expiresAt: '4102444800000' })
  expect([res.status, ((await res.json()) as { expiresAt: unknown }).expiresAt]).toEqual([201, null])
  const raw = deps.sqlite.query<{ expiresAt: string }, [string]>('SELECT expiresAt FROM mediaItemShares WHERE slug = ?').get('unit-share')!
  expect(raw.expiresAt).toBe('Invalid date')
  // LongTimeout(NaN) fires at once, before the share is tracked, so the remove finds nothing and the share stays open.
  await Bun.sleep(20)
  expect([(await open('unit-share')).status, adminEvents('share_closed')]).toEqual([200, []])
  deps.shares.close()
})

describe('share session cookie', () => {
  const setCookies = (res: Response) => res.headers.getSetCookie()

  test('a cookie that is not a uuid is cleared, then reused as the session id', async () => {
    const { open } = await setup()
    const res = await open(fixtureSlug, 'not-a-uuid')
    expect(res.status).toBe(200)
    const [cleared, set] = setCookies(res)
    expect(cleared).toBe('share_session_id=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    expect(set).toMatch(/^share_session_id=not-a-uuid; Max-Age=2592000; Path=\/; Expires=[^;]+; HttpOnly$/)
  })

  test('a valid uuid that is not version 4 is cleared too', async () => {
    const { open } = await setup()
    const v1 = 'c232ab00-9414-11ec-b3c8-9f6bdeced846'
    const cookies = setCookies(await open(fixtureSlug, v1))
    expect(cookies).toHaveLength(2)
    expect(cookies[0]).toStartWith('share_session_id=;')
  })

  test('an unknown v4 uuid is kept: one cookie, its value is the session id', async () => {
    const { open } = await setup()
    const v4 = crypto.randomUUID()
    const res = await open(fixtureSlug, v4)
    const body = (await res.json()) as { playbackSession: { deviceInfo: { deviceId: string } } }
    expect(setCookies(res)).toEqual([expect.stringMatching(new RegExp(`^share_session_id=${v4}; `))])
    expect(body.playbackSession.deviceInfo.deviceId).toBe(v4)
  })

  test('the session found by its cookie is reused without a new cookie, and ?t moves currentTime', async () => {
    const { open, deps } = await setup()
    const first = (await (await open(fixtureSlug)).json()) as { playbackSession: { id: string; deviceInfo: { deviceId: string } } }
    const res = await open(`${fixtureSlug}?t=2`, first.playbackSession.deviceInfo.deviceId)
    const again = (await res.json()) as { playbackSession: { id: string; currentTime: number } }
    expect([again.playbackSession.id, again.playbackSession.currentTime, setCookies(res)]).toEqual([first.playbackSession.id, 2, []])
    expect(deps.shares.openSharePlaybackSessions).toHaveLength(1)
  })
})

describe('share download', () => {
  test('a single-file item with no relPath is still an attachment, named after its path (res.download(path, null))', async () => {
    const { app, deps, share, open } = await setup()
    await deps.db.update(libraryItems).set({ isFile: true, path: SOLO_M4B, relPath: null }).where(eq(libraryItems.id, solo.id))
    expect((await share({ isDownloadable: true })).status).toBe(201)
    const sid = ((await (await open('unit-share')).json()) as { playbackSession: { deviceInfo: { deviceId: string } } }).playbackSession.deviceInfo.deviceId
    const res = await app.request(`${BASE}/public/share/unit-share/download`, { headers: { cookie: `share_session_id=${sid}` } })
    expect([res.status, res.headers.get('content-disposition')]).toEqual([200, 'attachment; filename="book.m4b"'])
  })

  test('a single-file item downloads the file as an attachment (res.download)', async () => {
    const { app, deps, share, open } = await setup()
    // No single-file item in the fixture: turn Book Solo into one.
    await deps.db.update(libraryItems).set({ isFile: true, path: SOLO_M4B, relPath: 'Author Two/book.m4b' }).where(eq(libraryItems.id, solo.id))
    expect((await share({ isDownloadable: true })).status).toBe(201)
    const sid = ((await (await open('unit-share')).json()) as { playbackSession: { deviceInfo: { deviceId: string } } }).playbackSession.deviceInfo.deviceId
    const res = await app.request(`${BASE}/public/share/unit-share/download`, { headers: { cookie: `share_session_id=${sid}` } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="book.m4b"')
    expect(res.headers.get('content-type')).toBe('audio/mp4')
    expect((await res.arrayBuffer()).byteLength).toBe(Bun.file(SOLO_M4B).size)
  })
})

// P2-R51 (legacy security bug, fixed): legacy lets any admin share any book or episode, and serves it whatever the owner may open.
describe('P2-R51: shares publish only what their owner may open', () => {
  test('creating a share of an item the admin may not open: 403 Forbidden, nothing written', async () => {
    const { deps, share, shareRow, adminEvents, limitAdmin } = await setup()
    await limitAdmin({ accessExplicitContent: false }) // Book Solo is explicit
    const res = await share({})
    expect([res.status, await res.text()]).toEqual([403, 'Forbidden'])
    expect(await shareRow('unit-share')).toBeUndefined()
    expect(adminEvents('share_open')).toEqual([])

    // A podcast episode is checked through its podcast's library item.
    const [books] = await deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book'))
    await limitAdmin({ accessExplicitContent: true, accessAllLibraries: false, librariesAccessible: [books!.id] })
    const [episode] = await deps.db.select({ id: podcastEpisodes.id }).from(podcastEpisodes).limit(1)
    const denied = await share({ mediaItemType: 'podcastEpisode', mediaItemId: episode!.id })
    expect([denied.status, await denied.text()]).toEqual([403, 'Forbidden'])
    expect(await shareRow('unit-share')).toBeUndefined()
    expect((await share({})).status).toBe(201) // the books library is still allowed
  })

  // P2-R53: 404 (no such item) → 403 (no access) → 409 (already shared), so a restricted admin cannot learn whether an item they may not open is shared.
  test('create order: a missing item 404, then the access 403, then the already-shared 409', async () => {
    const { share, limitAdmin } = await setup()
    expect((await share({})).status).toBe(201)
    const again = await share({ slug: 'other-slug' })
    expect([again.status, await again.text()]).toEqual([409, 'Item is already shared'])
    await limitAdmin({ accessExplicitContent: false }) // Book Solo is explicit
    const denied = await share({ slug: 'other-slug' })
    expect([denied.status, await denied.text()]).toEqual([403, 'Forbidden'])
    const missing = await share({ slug: 'unit-share', mediaItemId: crypto.randomUUID() })
    expect([missing.status, await missing.text()]).toEqual([404, 'Media item not found'])
  })

  test('the owner loses access: the share and its routes answer as a missing share (404); an owner who is gone too', async () => {
    const { app, deps, share, open, limitAdmin } = await setup()
    // Real files for the track and the cover, so each serving route answers 200 until the owner loses access.
    await deps.db.update(books).set({ audioFiles: sql`json_set(${books.audioFiles}, '$[0].metadata.path', ${SOLO_M4B})`, coverPath: join(dirname(SOLO_M4B), 'cover.jpg') }).where(eq(books.id, solo.mediaId))
    expect((await share({ isDownloadable: true })).status).toBe(201)
    const opened = await open('unit-share')
    expect(opened.status).toBe(200)
    const { playbackSession } = (await opened.json()) as { playbackSession: { deviceInfo: { deviceId: string }; audioTracks: Array<{ index: number }> } }
    const sid = playbackSession.deviceInfo.deviceId
    const cookie = { cookie: `share_session_id=${sid}` }
    const statuses = async () => [
      (await open('unit-share')).status,
      (await open('unit-share', sid)).status,
      (await app.request(`${BASE}/public/share/unit-share/track/${playbackSession.audioTracks[0]!.index}`, { headers: cookie })).status,
      (await app.request(`${BASE}/public/share/unit-share/cover`, { headers: cookie })).status,
      (await app.request(`${BASE}/public/share/unit-share/download`, { headers: cookie })).status,
      (await app.request(`${BASE}/public/share/unit-share/progress`, { method: 'PATCH', headers: { ...cookie, 'content-type': 'application/json' }, body: JSON.stringify({ currentTime: 1 }) })).status
    ]
    expect(await statuses()).toEqual([200, 200, 200, 200, 200, 204])

    await limitAdmin({ accessExplicitContent: false })
    expect(await statuses()).toEqual([404, 404, 404, 404, 404, 404])
    await limitAdmin({ accessExplicitContent: true })
    expect((await open('unit-share')).status).toBe(200)

    // The owner's row is gone (the share row's userId is set null; the registry still names the old id).
    const [admin] = await deps.db.select().from(users).where(eq(users.username, 'admin'))
    await deps.db.delete(users).where(eq(users.id, admin!.id))
    expect((await open('unit-share')).status).toBe(404)
  })
})
