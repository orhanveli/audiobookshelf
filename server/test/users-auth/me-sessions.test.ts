import { describe, expect, test } from 'bun:test'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// porting/users-auth.md: legacy hands a non-integer LIMIT/OFFSET to SQLite inside an async Express 4 handler; the rejection reaches
// `Server.js`'s unhandledRejection handler, which exits the process (DoS fix, P2-R26). Here: the 500 page.
describe('GET /me/sessions paging (legacy MeController.getSessions)', () => {
  const sessions = async (query: string) => {
    const { app } = await makeApp()
    const { user } = (await (await login(app, 'user')).json()) as { user: { accessToken: string } }
    return app.request(`${BASE}/api/me/sessions${query}`, { headers: { authorization: `Bearer ${user.accessToken}` } })
  }

  test('a fractional page whose offset is a whole number pages like legacy', async () => {
    const res = await sessions('?page=1.5&itemsPerPage=2')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ page: 1.5, itemsPerPage: 2, total: 2, numPages: 1, sessions: [] })
  })

  test.each(['?itemsPerPage=2.5', '?page=0.5&itemsPerPage=3', '?itemsPerPage=1e400'])('a non-integer LIMIT or OFFSET (%s) is the 500 error page', async (query) => {
    const res = await sessions(query)
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('Internal Server Error')
  })
})
