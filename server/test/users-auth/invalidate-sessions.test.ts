import { describe, expect, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { createAuthRateLimiter } from '../../src/auth/rate-limit'
import { sessions } from '../../src/db/schema'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'
import { fixtureUser } from '../helpers/fixture-items'

useTempDir()

const client = { ip: '127.0.0.1', userAgent: 'test' }

describe('TokenService.invalidateJwtSessionsForUser (legacy TokenManager.js:467-506)', () => {
  test('same user with a known refresh token: rotates that session (no grace token), deletes the others, returns the new tokens', async () => {
    const { app, deps } = await makeApp()
    const body = (await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as { user: { refreshToken: string } }
    const user = await fixtureUser(deps, 'user')
    const before = await deps.db.select().from(sessions).where(eq(sessions.userId, user.id))
    expect(before.length).toBe(2) // the fixture's session and this login

    const tokens = await deps.tokens.invalidateJwtSessionsForUser(user, user.id, body.user.refreshToken, client)
    expect(tokens).not.toBeNull()
    expect(tokens!.refreshToken).not.toBe(body.user.refreshToken)
    const after = await deps.db.select().from(sessions).where(eq(sessions.userId, user.id))
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ refreshToken: tokens!.refreshToken, lastRefreshToken: null, lastRefreshTokenExpiresAt: null })
    expect(after[0]!.id).toBe(before.find((s) => s.refreshToken === body.user.refreshToken)!.id)
    // The old token no longer refreshes; the new one does.
    expect((await deps.tokens.rotateRefreshToken(body.user.refreshToken))).toEqual({ error: 'Invalid refresh token' })
    expect('accessToken' in (await deps.tokens.rotateRefreshToken(tokens!.refreshToken))).toBe(true)
  })

  test('another acting user, no refresh token or an unknown one: deletes every session of the user, returns null', async () => {
    const { app, deps } = await makeApp()
    const body = (await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as { user: { refreshToken: string } }
    const user = await fixtureUser(deps, 'user')
    const admin = await fixtureUser(deps, 'admin')
    const count = async () => (await deps.db.select().from(sessions).where(eq(sessions.userId, user.id))).length

    expect(await deps.tokens.invalidateJwtSessionsForUser(user, admin.id, body.user.refreshToken, client)).toBeNull()
    expect(await count()).toBe(0)

    await login(app, 'user')
    expect(await deps.tokens.invalidateJwtSessionsForUser(user, user.id, undefined, client)).toBeNull()
    expect(await count()).toBe(0)

    await login(app, 'user')
    expect(await deps.tokens.invalidateJwtSessionsForUser(user, user.id, 'not-a-session-token', client)).toBeNull()
    expect(await count()).toBe(0)
    // Other users keep theirs.
    expect((await deps.db.select().from(sessions).where(eq(sessions.userId, admin.id))).length).toBe(1)
  })
})

describe('invalidateJwtSessionsForUser when the session changes between its read and the rotation', () => {
  async function racing(during: (deps: Awaited<ReturnType<typeof makeApp>>['deps'], refreshToken: string) => void) {
    const { app, deps } = await makeApp()
    const body = (await (await login(app, 'user', { 'x-return-tokens': 'true' })).json()) as { user: { refreshToken: string } }
    const user = await fixtureUser(deps, 'user')
    const tokens = deps.tokens as unknown as { generateRefreshToken: (u: unknown) => Promise<string> }
    const real = tokens.generateRefreshToken.bind(deps.tokens)
    spyOn(tokens, 'generateRefreshToken').mockImplementation(async (u) => {
      during(deps, body.user.refreshToken)
      return real(u)
    })
    const result = await deps.tokens.invalidateJwtSessionsForUser(user, user.id, body.user.refreshToken, client)
    return { result, left: await deps.db.select().from(sessions).where(eq(sessions.userId, user.id)) }
  }

  test('a concurrent logout deleted it: every session of the user is deleted, null', async () => {
    const { result, left } = await racing((deps, token) => deps.db.delete(sessions).where(eq(sessions.refreshToken, token)).run())
    expect(result).toBeNull()
    expect(left).toEqual([])
  })

  test('a concurrent refresh rotated it: that token is returned and kept, the other sessions are deleted', async () => {
    const { result, left } = await racing((deps, token) => deps.db.update(sessions).set({ refreshToken: 'rotated-elsewhere' }).where(eq(sessions.refreshToken, token)).run())
    expect(result?.refreshToken).toBe('rotated-elsewhere')
    expect(left.map((s) => s.refreshToken)).toEqual(['rotated-elsewhere'])
  })
})

describe('createAuthRateLimiter with a key (legacy getPasswordChangeRateLimiter: one bucket per user)', () => {
  const app = (key?: (c: import('hono').Context<AppEnv>) => string) =>
    new Hono<AppEnv>().patch('/x', createAuthRateLimiter({ windowMs: 60_000, max: 2, message: 'Too many' }, '', key), (c) => c.body('no', 400))

  test('key A over the limit is 429 while key B still passes', async () => {
    const limited = app((c) => c.req.header('x-key') ?? 'unknown-user')
    const hit = (key: string) => limited.request('/x', { method: 'PATCH', headers: { 'x-key': key } })
    expect((await hit('a')).status).toBe(400)
    expect((await hit('a')).status).toBe(400)
    const over = await hit('a')
    expect(over.status).toBe(429)
    expect(await over.json()).toEqual({ error: 'Too many' })
    const other = await hit('b')
    expect(other.status).toBe(400)
    expect(other.headers.get('ratelimit-remaining')).toBe('1')
  })

  test('without a key every request shares one bucket', async () => {
    const shared = app()
    const hit = (key: string) => shared.request('/x', { method: 'PATCH', headers: { 'x-key': key } })
    await hit('a')
    await hit('b')
    expect((await hit('c')).status).toBe(429)
  })
})

describe('PATCH /me/password limiter (legacy passwordChangeRateLimiter)', () => {
  test('40 failed changes per user, the 41st is 429; another user keeps its own bucket', async () => {
    const { app } = await makeApp()
    const tokenOf = async (username: 'user' | 'admin') => ((await (await login(app, username)).json()) as { user: { accessToken: string } }).user.accessToken
    const [userToken, adminToken] = [await tokenOf('user'), await tokenOf('admin')]
    const change = (token: string) =>
      app.request(`${BASE}/api/me/password`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'wrong', newPassword: 'next-pw' })
      })
    for (let i = 0; i < 40; i++) expect((await change(userToken)).status).toBe(400)
    expect((await change(userToken)).status).toBe(429)
    expect((await change(adminToken)).status).toBe(400)
  })

  test('a window reset keeps the bucket: a request from the old window that succeeds gives its hit back to the new one (express-rate-limit resetClient)', async () => {
    let now = 1_000_000
    const clock = spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      const limited = new Hono<AppEnv>().patch(
        '/x',
        createAuthRateLimiter({ windowMs: 60_000, max: 2, message: 'Too many' }, ''),
        async (c) => (c.req.header('x-slow') ? (await gate, c.body('ok', 200)) : c.body('no', 400))
      )
      const hit = (slow = false) => limited.request('/x', { method: 'PATCH', headers: slow ? { 'x-slow': '1' } : {} })
      const slow = hit(true) // counted in the first window
      now += 61_000 // the window ends while it runs
      expect((await hit()).headers.get('ratelimit-remaining')).toBe('1') // the reset window: this failure is its first hit
      release()
      expect((await slow).status).toBe(200) // gives its hit back to the reset bucket
      expect((await hit()).headers.get('ratelimit-remaining')).toBe('1')
    } finally {
      clock.mockRestore()
    }
  })
})
