import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { BASE, FIXTURE_DB, login, logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// Read from the fixture so a rebuilt fixture keeps the tests valid.
const [BOOKS, PODCASTS] = (() => {
  const db = new Database(FIXTURE_DB, { readonly: true })
  try {
    const idOf = (mediaType: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE mediaType = ?').get(mediaType)!.id
    return [idOf('book'), idOf('podcast')] as const
  } finally {
    db.close()
  }
})()

async function as(username: 'root' | 'user' | 'restricted') {
  const { app, deps } = await makeApp()
  const token = ((await (await login(app, username)).json()) as any).user.accessToken as string
  const get = (path: string) => app.request(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${token}` } })
  return Object.assign(get, { deps })
}

describe('GET /api/libraries', () => {
  test('all libraries in displayOrder for a user with accessAllLibraries', async () => {
    const body = (await (await (await as('user'))('/libraries')).json()) as any
    expect(body.libraries.map((l: any) => l.id)).toEqual([BOOKS, PODCASTS])
    expect(body.libraries[0].folders).toHaveLength(1)
  })
  test('a restricted user sees only librariesAccessible', async () => {
    const body = (await (await (await as('restricted'))('/libraries')).json()) as any
    expect(body.libraries.map((l: any) => l.id)).toEqual([BOOKS])
  })
  test('anonymous is 401', async () => {
    const { app } = await makeApp()
    expect((await app.request(`${BASE}/api/libraries`)).status).toBe(401)
  })
})

describe('GET /api/libraries/:id', () => {
  test('accessible library', async () => {
    const res = await (await as('restricted'))(`/libraries/${BOOKS}`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).id).toBe(BOOKS)
  })
  test('inaccessible is 403 text, unknown id is 403 for a restricted user but 404 for others', async () => {
    const restricted = await as('restricted')
    const denied = await restricted(`/libraries/${PODCASTS}`)
    expect([denied.status, await denied.text()]).toEqual([403, 'Forbidden'])
    expect((await restricted('/libraries/nope')).status).toBe(403)
    // The id is client-controlled: control characters must not reach the log as a second line.
    logs.warn.mockClear()
    await restricted('/libraries/x%0A[Server]%20forged')
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[LibraryController] Library x [Server] forged not accessible to user restricted')
    const missing = await (await as('user'))('/libraries/nope')
    expect([missing.status, await missing.text(), missing.headers.get('content-type')]).toEqual([404, 'Library not found', 'text/html; charset=utf-8'])
  })
  test('limit and page must be non-negative integers after Number() coercion', async () => {
    const get = await as('user')
    for (const q of ['limit=-1', 'page=1.5', 'limit=Infinity']) {
      const res = await get(`/libraries/${BOOKS}?${q}`)
      expect([q, res.status]).toEqual([q, 400])
      expect(await res.text()).toBe(`Invalid request. ${q.split('=')[0]} must be a positive integer`)
    }
    for (const q of ['limit=abc', 'limit=0', 'page=3', 'limit=-1&limit=2']) expect([q, (await get(`/libraries/${BOOKS}?${q}`)).status]).toEqual([q, 200])
  })
  // qs arrays, as Express builds them: Number(['-1']) is -1, Number(['2']) is 2, a longer array is NaN and becomes 0.
  test('limit[] and page[0] array forms are coerced like legacy', async () => {
    const get = await as('user')
    for (const [q, key] of [['limit[]=-1', 'limit'], ['limit[0]=-1', 'limit'], ['page[]=1.5', 'page'], ['limit[]=Infinity', 'limit']] as const) {
      const res = await get(`/libraries/${BOOKS}?${q}`)
      expect([q, res.status, await res.text()]).toEqual([q, 400, `Invalid request. ${key} must be a positive integer`])
    }
    for (const q of ['limit[]=2', 'limit[]=-1&limit[]=2', 'limit[a]=-1', 'page[]=abc']) expect([q, (await get(`/libraries/${BOOKS}?${q}`)).status]).toEqual([q, 200])
  })
})

describe('folder order', () => {
  test('list orders folders by id (legacy planner order), a single library keeps rowid order', async () => {
    const get = await as('user')
    // Inserted zzz then aaa, so id order and rowid order differ.
    for (const id of ['zzz-folder', 'aaa-folder']) {
      get.deps.sqlite.run("INSERT INTO libraryFolders (id, path, createdAt, updatedAt, libraryId) VALUES (?, '/x', '2026-12-07 00:00:00.000 +00:00', '2026-12-07 00:00:00.000 +00:00', ?)", [id, BOOKS])
    }
    const ids = (folders: any[]) => folders.map((f) => f.id)
    const inDb = (order: string) => get.deps.sqlite.query<{ id: string }, [string]>(`SELECT id FROM libraryFolders WHERE libraryId = ? ORDER BY ${order}`).all(BOOKS).map((r) => r.id)
    const list = ((await (await get('/libraries')).json()) as any).libraries.find((l: any) => l.id === BOOKS)
    const one = (await (await get(`/libraries/${BOOKS}`)).json()) as any
    expect(ids(list.folders)).toEqual(inDb('id'))
    expect(ids(one.folders)).toEqual(inDb('rowid'))
    // The two orders must differ, or this test proves nothing.
    expect(inDb('id')).not.toEqual(inDb('rowid'))
  })
})
