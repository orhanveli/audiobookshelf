import { describe, expect, test } from 'bun:test'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'

useTempDir()

describe('POST /me/ereader-devices (legacy MeController.updateUserEReaderDevices)', () => {
  test('a null entry is a 400 like an entry without a name (legacy exits the process, porting/users-auth.md)', async () => {
    const { app } = await makeApp()
    const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
    const res = await app.request(`${BASE}/api/me/ereader-devices`, {
      method: 'POST',
      headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ereaderDevices: [null] })
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('Invalid payload. ereaderDevices array items must have name and email')
  })
})
