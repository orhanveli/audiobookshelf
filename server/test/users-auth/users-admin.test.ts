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
  /** The users whose sockets were told to read them again, in order with the events. */
  const realtime = () => recording.calls.filter((c: PortCall) => c.port === 'realtime').map((c: PortCall) => [c.method, c.args[0]])
  return { deps, call, actingId: user.id, emits, realtime }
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

  test('the open sockets of an updated and of a deleted user learn it before the event goes out', async () => {
    const { deps, call, actingId, realtime } = await setup()
    const { id } = await fixtureUser(deps, 'user')
    const before = realtime().length
    expect((await call('PATCH', `/users/${id}`, { type: 'guest' })).status).toBe(200)
    expect((await call('PATCH', `/users/${id}`, {})).status).toBe(200)
    expect((await call('DELETE', `/users/${id}`)).status).toBe(200)
    expect(realtime().slice(before)).toEqual([
      ['usersChanged', id],
      ['clientEmitter', actingId],
      ['usersChanged', id],
      ['adminEmitter', 'user_removed']
    ])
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

describe('PATCH /users/:id isActive (legacy Sequelize BOOLEAN sanitize through the shared parseSequelizeBool)', () => {
  async function inactiveUser() {
    const ctx = await setup()
    const target = await fixtureUser(ctx.deps, 'user')
    await ctx.call('PATCH', `/users/${target.id}`, { isActive: false })
    return { ...ctx, target, row: () => fixtureUser(ctx.deps, 'user') }
  }

  test("'false' on an inactive user: same answer and emit, nothing written, updatedAt not re-stamped (legacy save() sees no change)", async () => {
    const { call, target, row, emits } = await inactiveUser()
    const before = await row()
    expect(before.isActive).toBe(false)
    const res = await call('PATCH', `/users/${target.id}`, { isActive: 'false' })
    expect(((await res.json()) as { user: { isActive: unknown } }).user.isActive).toBe(false)
    expect(emits('clientEmitter', 'user_updated').length).toBeGreaterThan(0)
    expect(await row()).toEqual(before)
  })

  test('an equal lastSeen is no change either', async () => {
    const { call, target, row } = await inactiveUser()
    await call('PATCH', `/users/${target.id}`, { lastSeen: 1700000000000 })
    const before = await row()
    expect(before.lastSeen?.valueOf()).toBe(1700000000000)
    await call('PATCH', `/users/${target.id}`, { lastSeen: 1700000000000 })
    expect(await row()).toEqual(before)
  })

  // SQLite's numeric affinity never converts hex, binary or octal text, nor text with a leading non-ASCII space: legacy keeps
  // the string, which is truthy.
  test.each([['0x0'], ['0b0'], ['0o0'], ['\u00a00'], ['yes']])('%p activates an inactive user, as legacy', async (value) => {
    const { call, target, row } = await inactiveUser()
    const res = await call('PATCH', `/users/${target.id}`, { isActive: value })
    expect(((await res.json()) as { user: { isActive: unknown } }).user.isActive).toBe(value) // echoed as given, like legacy
    expect((await row()).isActive).toBe(value as unknown as boolean) // stored as given (P2-R33)
  })

  // The column's affinity stores numeric text, ASCII whitespace trimmed, as a number.
  test.each([['0'], [' 0']])("%p is stored as 0: the user stays inactive, as legacy (P2-R33)", async (value) => {
    const { call, target, row } = await inactiveUser()
    const res = await call('PATCH', `/users/${target.id}`, { isActive: value })
    expect(((await res.json()) as { user: { isActive: unknown } }).user.isActive).toBe(value)
    expect((await row()).isActive).toBe(false)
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

