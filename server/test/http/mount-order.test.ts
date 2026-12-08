import { expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { createApp } from '../../src/app'
import * as playback from '../../src/routes/api/playback'
import * as usersAuth from '../../src/routes/api/users-auth'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// playback is mounted before users-auth, so its literal `/users/online` wins over users-auth's `/users/:id` (legacy ApiRouter order).
test('a literal path in an earlier-mounted area router wins over a :param in a later one', async () => {
  const { app: loginApp, deps } = await makeApp()
  const token = ((await (await login(loginApp, 'root')).json()) as any).user.accessToken as string
  const spies = [
    spyOn(playback, 'playbackRoutes').mockImplementation(() => new Hono<AppEnv>().get('/users/online', (c) => c.text('playback'))),
    spyOn(usersAuth, 'usersAuthRoutes').mockImplementation(() => new Hono<AppEnv>().get('/users/:id', (c) => c.text(`users-auth ${c.req.param('id')}`)))
  ]
  try {
    const app = createApp(deps)
    const get = (path: string) => app.request(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${token}` } })
    expect(await (await get('/users/online')).text()).toBe('playback')
    expect(await (await get('/users/abc')).text()).toBe('users-auth abc')
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
})
