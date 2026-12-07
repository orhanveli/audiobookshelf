import { describe, expect, test } from 'bun:test'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

const BOOKS = '379af2fa-e5c0-4e75-9552-b427a18f85b5'
const PODCASTS = 'e17e72da-5a38-402d-b23a-78f7976b9cff'

async function as(username: 'root' | 'user' | 'restricted') {
  const { app } = await makeApp()
  const token = ((await (await login(app, username)).json()) as any).user.accessToken as string
  return (path: string) => app.request(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${token}` } })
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
})
