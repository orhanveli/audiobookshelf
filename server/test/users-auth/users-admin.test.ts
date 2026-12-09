import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { apiKeys, sessions, users } from '../../src/db/schema'
import { BASE, login, logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts, type PortCall } from '../helpers/recording-ports'
import { fixtureUser } from '../helpers/fixture-items'

useTempDir()

async function setup(as: 'admin' | 'root' = 'admin') {
  const recording = recordingPorts()
  const { app, deps } = await makeApp({ ports: recording.ports })
  const { user } = (await (await login(app, as)).json()) as { user: { id: string; accessToken: string } }
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`${BASE}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${user.accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const emits = (method: string, event: string) => recording.calls.filter((c: PortCall) => c.port === 'realtime' && c.method === method && c.args[method === 'adminEmitter' ? 0 : 1] === event)
  return { deps, call, actingId: user.id, emits }
}

describe('UserController.update (legacy quirks)', () => {
  test('emits user_updated to the acting admin, not to the edited user', async () => {
    const { deps, call, actingId, emits } = await setup()
    const target = await fixtureUser(deps, 'user')
    expect((await call('PATCH', `/users/${target.id}`, { email: 'x@example.com' })).status).toBe(200)
    const [emit] = emits('clientEmitter', 'user_updated')
    expect(emit!.args[0]).toBe(actingId)
    expect((emit!.args[2] as { id: string; email: string }).id).toBe(target.id)
    expect((emit!.args[2] as { email: string }).email).toBe('x@example.com')
  })

  test('no change: no emit', async () => {
    const { deps, call, emits } = await setup()
    const target = await fixtureUser(deps, 'user')
    expect((await call('PATCH', `/users/${target.id}`, { email: target.email ?? undefined })).status).toBe(200)
    expect(emits('clientEmitter', 'user_updated')).toHaveLength(0)
  })

  test('invalidates JWT sessions only on a username or password change', async () => {
    const { deps, call } = await setup()
    const invalidate = spyOn(deps.tokens, 'invalidateJwtSessionsForUser')
    const target = await fixtureUser(deps, 'user')
    await call('PATCH', `/users/${target.id}`, { email: 'x@example.com', permissions: { download: false }, isActive: true })
    expect(invalidate).toHaveBeenCalledTimes(0)
    await call('PATCH', `/users/${target.id}`, { password: 'next-pw' })
    expect(invalidate).toHaveBeenCalledTimes(1)
    await call('PATCH', `/users/${target.id}`, { username: 'renamed' })
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(invalidate.mock.calls[1]![0].username).toBe('renamed')
  })
})

describe('UserController.create', () => {
  test('emits user_added to admins with the new user', async () => {
    const { call, emits } = await setup()
    const res = await call('POST', '/users', { username: 'newbie', password: 'pw' })
    expect(res.status).toBe(200)
    const { user } = (await res.json()) as { user: { id: string } }
    const [emit] = emits('adminEmitter', 'user_added')
    expect((emit!.args[1] as { id: string }).id).toBe(user.id)
  })
})

describe('UserController.unlinkFromOpenID', () => {
  test('a linked user: clears the sub and emits user_updated to the acting user', async () => {
    const { deps, call, actingId, emits } = await setup()
    const target = await fixtureUser(deps, 'user')
    deps.db.update(users).set({ extraData: { ...target.extraData, authOpenIDSub: 'sub-1' } }).where(eq(users.id, target.id)).run()
    expect((await call('PATCH', `/users/${target.id}/openid-unlink`)).status).toBe(200)
    expect((await fixtureUser(deps, 'user')).extraData?.authOpenIDSub).toBeNull()
    const [emit] = emits('clientEmitter', 'user_updated')
    expect(emit!.args[0]).toBe(actingId)
    expect((emit!.args[2] as { hasOpenIDLink: boolean }).hasOpenIDLink).toBe(false)
  })
})

describe('API keys', () => {
  test('the secret is only in the create response: never listed, stored or logged', async () => {
    const { deps, call } = await setup()
    const target = await fixtureUser(deps, 'user')
    const res = await call('POST', '/api-keys', { name: 'k', userId: target.id, isActive: true })
    const { apiKey } = (await res.json()) as { apiKey: { apiKey: string; id: string } }
    expect(apiKey.apiKey).toMatch(/^ey/)
    const listed = await (await call('GET', '/api-keys')).text()
    expect(listed).not.toContain(apiKey.apiKey)
    expect(JSON.stringify(await deps.db.select().from(apiKeys))).not.toContain(apiKey.apiKey)
    for (const level of ['error', 'warn', 'info'] as const) expect(JSON.stringify(logs[level].mock.calls)).not.toContain(apiKey.apiKey)
    // The key works as a credential.
    expect((await deps.tokens.verifyAccessToken(apiKey.apiKey))?.id).toBe(target.id)
  })

  test('update with nothing to change answers only id, username and type of the user (legacy leaks the whole row)', async () => {
    const { call } = await setup()
    const { apiKeys: [key] } = (await (await call('GET', '/api-keys')).json()) as { apiKeys: Array<{ id: string }> }
    const body = (await (await call('PATCH', `/api-keys/${key!.id}`, {})).json()) as { apiKey: { user: Record<string, unknown> } }
    expect(Object.keys(body.apiKey.user)).toEqual(['id', 'username', 'type'])
  })

  test('a key without its user answers 404 and is not changed (legacy throws and the process exits)', async () => {
    const { deps, call } = await setup()
    const [key] = await deps.db.select().from(apiKeys)
    deps.db.update(apiKeys).set({ userId: null }).where(eq(apiKeys.id, key!.id)).run()
    expect((await call('PATCH', `/api-keys/${key!.id}`, { isActive: false })).status).toBe(404)
    expect((await deps.db.select().from(apiKeys).where(eq(apiKeys.id, key!.id)))[0]!.isActive).toBe(true)
  })
})

describe('PATCH /users/:id isActive (legacy Sequelize BOOLEAN sanitize, then SQLite numeric affinity)', () => {
  test("'false' and '0' keep an inactive user inactive, 'yes' activates it", async () => {
    const { deps, call } = await setup()
    const target = await fixtureUser(deps, 'user')
    const isActive = async () => (await fixtureUser(deps, 'user')).isActive
    await call('PATCH', `/users/${target.id}`, { isActive: false })
    expect(await isActive()).toBe(false)
    const res = await call('PATCH', `/users/${target.id}`, { isActive: 'false' })
    expect(((await res.json()) as { user: { isActive: unknown } }).user.isActive).toBe(false)
    expect(await isActive()).toBe(false)
    await call('PATCH', `/users/${target.id}`, { isActive: '0' })
    expect(await isActive()).toBe(false)
    await call('PATCH', `/users/${target.id}`, { isActive: 'yes' })
    expect(await isActive()).toBe(true)
  })
})

describe('PATCH /users/:id with a non-string password (security fix, P2-R30)', () => {
  test.each([[1], [true], [{}], [['x']]])('%p: 400 Invalid password, nothing written, no session dropped', async (password) => {
    const { deps, call } = await setup()
    const invalidate = spyOn(deps.tokens, 'invalidateJwtSessionsForUser')
    const target = await fixtureUser(deps, 'user')
    const sessionsBefore = await deps.db.select().from(sessions).where(eq(sessions.userId, target.id))
    const res = await call('PATCH', `/users/${target.id}`, { password, email: 'x@example.com' })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('Invalid password')
    expect(await fixtureUser(deps, 'user')).toEqual(target)
    expect(await deps.db.select().from(sessions).where(eq(sessions.userId, target.id))).toEqual(sessionsBefore)
    expect(invalidate).toHaveBeenCalledTimes(0)
  })
})

describe('GET /users include', () => {
  test('a repeated include is ignored (legacy calls .split on the array and the process exits)', async () => {
    const { call } = await setup()
    const res = await call('GET', '/users?include=latestSession&include=latestSession')
    expect(res.status).toBe(200)
    const { users: list } = (await res.json()) as { users: Array<Record<string, unknown>> }
    expect(list.some((u) => 'latestSession' in u)).toBe(false)
  })
})

describe('PATCH /users/:id/openid-unlink for a user not linked', () => {
  test('200, no user_updated, nothing written', async () => {
    const { deps, call, emits } = await setup()
    const target = await fixtureUser(deps, 'user')
    expect((await call('PATCH', `/users/${target.id}/openid-unlink`)).status).toBe(200)
    expect(emits('clientEmitter', 'user_updated')).toHaveLength(0)
    expect(await fixtureUser(deps, 'user')).toEqual(target)
  })
})

