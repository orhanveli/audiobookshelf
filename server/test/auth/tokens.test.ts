import { describe, expect, test } from 'bun:test'
import { SignJWT } from 'jose'
import { useTempDir, makeApp, legacyTokens, logs, logPrefix } from './helpers'
import { sessions, apiKeys, users } from '../../src/db/schema'
import { eq } from 'drizzle-orm'

useTempDir()

const enc = (s: string) => new TextEncoder().encode(s)
const signed = (secret: string, payload: Record<string, unknown>, exp?: number) => {
  const jwt = new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
  if (exp !== undefined) jwt.setExpirationTime(exp)
  return jwt.sign(enc(secret))
}
const now = () => Math.floor(Date.now() / 1000)
const FIXTURE_API_KEY = (await Bun.file(`${import.meta.dir}/../../../contract/fixtures/api-key.json`).json()) as { id: string; token: string }
const info = { ip: '203.0.113.7', userAgent: 'bun-test' }

async function setup(env?: Record<string, string>) {
  const { deps } = await makeApp({ env })
  deps.sqlite.run('DELETE FROM sessions') // the fixture ships two sessions from its build
  const secret = deps.settings.serverSettings.tokenSecret!
  const user = (await deps.users.getByUsername('user'))!
  return { deps, tokens: deps.tokens, secret, user }
}

describe('verifyAccessToken', () => {
  test('accepts access tokens minted by legacy jsonwebtoken (with and without expiry)', async () => {
    const { tokens, user } = await setup()
    expect((await tokens.verifyAccessToken(legacyTokens.accessToken))?.id).toBe(user.id)
    const old = await tokens.verifyAccessToken(legacyTokens.oldNoExpToken)
    expect(old?.id).toBe(user.id)
    expect(old?.isOldToken).toBe(true)
  })

  test('tokens we sign are accepted by legacy jsonwebtoken.verify with the same secret', async () => {
    const { tokens, secret, user } = await setup()
    // @ts-expect-error legacy CommonJS, no types
    const legacyJwt = (await import('../../../legacy/server/libs/jsonwebtoken')).default as { verify(t: string, s: string): Record<string, unknown> }
    const { accessToken, refreshToken } = await tokens.createSessionTokens(user, info)
    expect(legacyJwt.verify(accessToken, secret)).toMatchObject({ userId: user.id, username: 'user', type: 'access' })
    expect(legacyJwt.verify(refreshToken, secret)).toMatchObject({ userId: user.id, type: 'refresh' })
    expect(legacyJwt.verify(await tokens.generateAccessToken(user), secret)).toMatchObject({ userId: user.id, username: 'user' })
  })

  test('a refresh token is not an access token', async () => {
    const { tokens } = await setup()
    expect(await tokens.verifyAccessToken(legacyTokens.refreshToken)).toBeNull()
  })

  test('expired, tampered, garbage and wrong-secret tokens are rejected; payload without userId too', async () => {
    const { tokens, secret, user } = await setup()
    expect(await tokens.verifyAccessToken(await signed(secret, { userId: user.id, type: 'access' }, now() - 5))).toBeNull()
    // Mid-signature: the last base64url character carries two unused bits, so changing it can leave the signature the same
    const mid = legacyTokens.accessToken.length - 20
    const tampered = legacyTokens.accessToken.slice(0, mid) + (legacyTokens.accessToken[mid] === 'A' ? 'B' : 'A') + legacyTokens.accessToken.slice(mid + 1)
    expect(await tokens.verifyAccessToken(tampered)).toBeNull()
    expect(await tokens.verifyAccessToken('garbage')).toBeNull()
    expect(await tokens.verifyAccessToken(await signed('another-secret', { userId: user.id, type: 'access' }, now() + 60))).toBeNull()
    expect(await tokens.verifyAccessToken(await signed(secret, { username: 'user' }, now() + 60))).toBeNull()
    expect((await tokens.verifyAccessToken(await signed(secret, { userId: user.id, type: 'access' }, now() + 60)))?.id).toBe(user.id)
  })

  test('inactive user is rejected', async () => {
    const { tokens, deps } = await setup()
    deps.sqlite.run("UPDATE users SET isActive = 0 WHERE username = 'user'")
    expect(await tokens.verifyAccessToken(legacyTokens.accessToken)).toBeNull()
  })

  test('a pre-2.3.0 token with the old user id finds the user through extraData.oldUserId', async () => {
    const { tokens, deps, user } = await setup()
    expect(await tokens.verifyAccessToken(legacyTokens.oldUserIdToken)).toBeNull()
    deps.sqlite.run('UPDATE users SET extraData = ? WHERE id = ?', [JSON.stringify({ oldUserId: 'legacy-old-user-id' }), user.id])
    expect((await tokens.verifyAccessToken(legacyTokens.oldUserIdToken))?.id).toBe(user.id)
  })

  test('API key token resolves to the key owner', async () => {
    const { tokens, deps } = await setup()
    const admin = (await deps.users.getByUsername('admin'))!
    expect((await tokens.verifyAccessToken(FIXTURE_API_KEY.token))?.id).toBe(admin.id)
  })

  test('inactive API key, or one whose user is inactive, is rejected', async () => {
    const { tokens, deps } = await setup()
    deps.sqlite.run("UPDATE users SET isActive = 0 WHERE username = 'admin'")
    expect(await tokens.verifyAccessToken(FIXTURE_API_KEY.token)).toBeNull()
    deps.sqlite.run("UPDATE users SET isActive = 1 WHERE username = 'admin'")
    deps.sqlite.run('UPDATE apiKeys SET isActive = 0')
    expect(await tokens.verifyAccessToken(FIXTURE_API_KEY.token)).toBeNull()
  })

  test('expired API key token is rejected and the key is marked inactive, like legacy', async () => {
    const { tokens, deps, secret } = await setup()
    const token = await signed(secret, { keyId: FIXTURE_API_KEY.id, name: 'contract-key', type: 'api' }, now() - 10)
    expect(await tokens.verifyAccessToken(token)).toBeNull()
    const [key] = await deps.db.select().from(apiKeys).where(eq(apiKeys.id, FIXTURE_API_KEY.id))
    expect(key!.isActive).toBe(false)
    // and stays unusable even with a non-expiring token
    expect(await tokens.verifyAccessToken(FIXTURE_API_KEY.token)).toBeNull()
  })

  test('API key whose token has no exp never expires on its own', async () => {
    const { tokens } = await setup()
    expect(await tokens.verifyAccessToken(FIXTURE_API_KEY.token)).not.toBeNull()
  })
})

describe('token handling', () => {
  test('signed tokens carry the typ: JWT header jsonwebtoken writes', async () => {
    const { tokens, user } = await setup()
    const { accessToken } = await tokens.createSessionTokens(user, info)
    expect(JSON.parse(Buffer.from(accessToken.split('.')[0]!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' })
  })

  test('a wiring bug is not swallowed as a bad token: verifying before init() throws', async () => {
    const { deps } = await setup()
    const { TokenService } = await import('../../src/services/tokens')
    const fresh = new TokenService(deps)
    await expect(fresh.verifyAccessToken(legacyTokens.accessToken)).rejects.toThrow('has not run')
    // while a malformed token is just null
    expect(await deps.tokens.verifyAccessToken('not.a.jwt')).toBeNull()
    expect(await deps.tokens.verifyAccessToken(`${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from('not json').toString('base64url')}.sig`)).toBeNull()
  })

  test('getByIdOrOldId prefers the real id and only falls back to oldUserId on a miss', async () => {
    const { deps, user } = await setup()
    const admin = (await deps.users.getByUsername('admin'))!
    // admin carries user's id as its oldUserId: the real id still wins
    deps.sqlite.run('UPDATE users SET extraData = ? WHERE id = ?', [JSON.stringify({ oldUserId: user.id }), admin.id])
    expect((await deps.users.getByIdOrOldId(user.id))?.id).toBe(user.id)
    expect((await deps.users.getByIdOrOldId('no-such-id'))).toBeNull()
  })
})

describe('token secret', () => {
  test('fresh DB: generated like legacy (256 random bytes, base64) and persisted', async () => {
    const { deps } = await makeApp({ fixture: false })
    const secret = deps.settings.serverSettings.tokenSecret
    expect(secret).toBeString()
    expect(Buffer.from(secret!, 'base64')).toHaveLength(256)
    const stored = deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!
    expect(JSON.parse(stored.value).tokenSecret).toBe(secret)
  })

  test('existing DB keeps its stored secret across restarts', async () => {
    const { deps } = await setup()
    const stored = deps.settings.serverSettings.tokenSecret
    expect(stored).toBeString()
    deps.sqlite.close()
    const again = await makeApp({ fixture: false })
    expect(again.deps.settings.serverSettings.tokenSecret).toBe(stored)
  })

  test('JWT_SECRET_KEY wins and is never written to the DB', async () => {
    const { deps, tokens, user } = await setup({ JWT_SECRET_KEY: 'env-secret' })
    const stored = deps.sqlite.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!
    expect(stored.value).not.toContain('env-secret')
    expect(await tokens.verifyAccessToken(legacyTokens.accessToken)).toBeNull() // minted with the DB secret
    expect((await tokens.verifyAccessToken(await signed('env-secret', { userId: user.id, type: 'access' }, now() + 60)))?.id).toBe(user.id)
  })
})

describe('sessions', () => {
  test('createSessionTokens stores a session with ip, user agent and expiry', async () => {
    const { tokens, deps, user } = await setup({ REFRESH_TOKEN_EXPIRY: '1000' })
    const before = Date.now()
    const { refreshToken } = await tokens.createSessionTokens(user, info)
    const [s] = await deps.db.select().from(sessions).where(eq(sessions.refreshToken, refreshToken))
    expect(s).toMatchObject({ userId: user.id, ipAddress: '203.0.113.7', userAgent: 'bun-test', lastRefreshToken: null })
    expect(s!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 1_000_000 - 5)
    expect(s!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000_000)
  })

  test('rotate: new refresh token, old one kept in the grace window, user returned', async () => {
    const { tokens, deps, user } = await setup({ REFRESH_TOKEN_GRACE_PERIOD: '600' })
    const first = await tokens.createSessionTokens(user, info)
    const rotated = await tokens.rotateRefreshToken(first.refreshToken)
    if ('error' in rotated) throw new Error(rotated.error)
    expect(rotated.refreshToken).not.toBe(first.refreshToken)
    expect(rotated.user.id).toBe(user.id)
    const [s] = await deps.db.select().from(sessions).where(eq(sessions.userId, user.id))
    expect(s).toMatchObject({ refreshToken: rotated.refreshToken, lastRefreshToken: first.refreshToken })
    expect(s!.lastRefreshTokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 590_000)
    expect(s!.lastRefreshTokenExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 600_000)
  })

  test('the old token inside the grace window returns the already-rotated token without rotating again', async () => {
    const { tokens, user } = await setup()
    const first = await tokens.createSessionTokens(user, info)
    const second = await tokens.rotateRefreshToken(first.refreshToken)
    const retry = await tokens.rotateRefreshToken(first.refreshToken)
    if ('error' in second || 'error' in retry) throw new Error('unexpected error')
    expect(retry.refreshToken).toBe(second.refreshToken)
    expect(retry.accessToken).toBeString()
  })

  test('the old token after the grace window is invalid', async () => {
    const { tokens, deps, user } = await setup()
    const first = await tokens.createSessionTokens(user, info)
    await tokens.rotateRefreshToken(first.refreshToken)
    deps.sqlite.run("UPDATE sessions SET lastRefreshTokenExpiresAt = '2000-01-01 00:00:00.000 +00:00'")
    expect(await tokens.rotateRefreshToken(first.refreshToken)).toEqual({ error: 'Invalid refresh token' })
  })

  test('error messages match legacy handleRefreshToken', async () => {
    const { tokens, deps, secret, user } = await setup()
    expect(await tokens.rotateRefreshToken('garbage')).toEqual({ error: 'Invalid refresh token' })
    expect(await tokens.rotateRefreshToken(legacyTokens.accessToken)).toEqual({ error: 'Invalid token type' })
    // validly signed refresh token that has no session
    expect(await tokens.rotateRefreshToken(legacyTokens.refreshToken)).toEqual({ error: 'Invalid refresh token' })
    // expired JWT: reported expired and its session removed
    const expired = await signed(secret, { userId: user.id, type: 'refresh', jti: 'x' }, now() - 5)
    deps.sqlite.run("INSERT INTO sessions (id, refreshToken, expiresAt, createdAt, updatedAt, userId) VALUES ('s1', ?, '2099-01-01 00:00:00.000 +00:00', '2020-01-01 00:00:00.000 +00:00', '2020-01-01 00:00:00.000 +00:00', ?)", [expired, user.id])
    expect(await tokens.rotateRefreshToken(expired)).toEqual({ error: 'Refresh token expired' })
    expect(deps.sqlite.query('SELECT count(*) AS n FROM sessions WHERE id = ?').get('s1')).toEqual({ n: 0 })
    // session past its expiresAt in the DB: expired and removed
    const { refreshToken } = await tokens.createSessionTokens(user, info)
    deps.sqlite.run("UPDATE sessions SET expiresAt = '2000-01-01 00:00:00.000 +00:00' WHERE refreshToken = ?", [refreshToken])
    expect(await tokens.rotateRefreshToken(refreshToken)).toEqual({ error: 'Refresh token expired' })
    expect(deps.sqlite.query('SELECT count(*) AS n FROM sessions WHERE refreshToken = ?').get(refreshToken)).toEqual({ n: 0 })
    // inactive user
    const live = await tokens.createSessionTokens(user, info)
    await deps.db.update(users).set({ isActive: false }).where(eq(users.id, user.id))
    expect(await tokens.rotateRefreshToken(live.refreshToken)).toEqual({ error: 'User not found or inactive' })
  })

  test('a logout landing between the session read and the rotation answers "Invalid refresh token", no tokens', async () => {
    const { tokens, deps, user } = await setup()
    const { refreshToken } = await tokens.createSessionTokens(user, info)
    // The session is deleted while rotateRefreshToken awaits the user lookup (a concurrent logout / allDevices logout).
    const getById = deps.users.getById.bind(deps.users)
    deps.users.getById = async (id) => {
      deps.sqlite.run('DELETE FROM sessions')
      return getById(id)
    }
    expect(await tokens.rotateRefreshToken(refreshToken)).toEqual({ error: 'Invalid refresh token' })
    expect(deps.sqlite.query('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })

  test('invalidateUserSessions removes every session of that user only', async () => {
    const { tokens, deps, user } = await setup()
    const admin = (await deps.users.getByUsername('admin'))!
    await tokens.createSessionTokens(user, info)
    await tokens.createSessionTokens(user, info)
    await tokens.createSessionTokens(admin, info)
    const before = (deps.sqlite.query('SELECT count(*) AS n FROM sessions').get() as { n: number }).n
    await tokens.invalidateUserSessions(user.id)
    expect(deps.sqlite.query('SELECT userId FROM sessions WHERE userId = ?').all(user.id)).toHaveLength(0)
    expect((deps.sqlite.query('SELECT count(*) AS n FROM sessions').get() as { n: number }).n).toBe(before - 2)
  })
})

describe('verifySocketToken', () => {
  const message = async (tokens: { verifySocketToken(t: unknown): Promise<unknown> }, token: unknown) => ((await tokens.verifySocketToken(token)) as { message?: string }).message

  test('garbage, a non-string, a refresh token and a token for a missing user are an invalid token', async () => {
    const { tokens, secret } = await setup()
    expect(await tokens.verifySocketToken('garbage')).toEqual({ message: 'Invalid token' })
    for (const token of [undefined, null, 42, { token: legacyTokens.accessToken }]) expect(await message(tokens, token)).toBe('Invalid token')
    expect(await message(tokens, legacyTokens.refreshToken)).toBe('Invalid token')
    expect(await message(tokens, await signed(secret, { userId: 'no-such-user', type: 'access' }, now() + 60))).toBe('Invalid token')
    expect(await message(tokens, await signed(secret, { username: 'user' }, now() + 60))).toBe('Invalid token')
  })

  test('an inactive API key, or one whose user is gone, is an invalid API key', async () => {
    const { tokens, deps } = await setup()
    deps.sqlite.run('UPDATE apiKeys SET isActive = 0')
    expect(await tokens.verifySocketToken(FIXTURE_API_KEY.token)).toEqual({ message: 'Invalid API key' })
    deps.sqlite.run('UPDATE apiKeys SET isActive = 1')
    deps.sqlite.run('PRAGMA foreign_keys = OFF')
    deps.sqlite.run("UPDATE apiKeys SET userId = 'gone'")
    expect(await tokens.verifySocketToken(FIXTURE_API_KEY.token)).toEqual({ message: 'Invalid API key' })
  })

  test('an expired API key is reported expired and deactivated in the DB', async () => {
    const { tokens, deps, secret } = await setup()
    const token = await signed(secret, { keyId: FIXTURE_API_KEY.id, name: 'contract-key', type: 'api' }, now() - 10)
    expect(await tokens.verifySocketToken(token)).toEqual({ message: 'API key expired' })
    expect(deps.sqlite.query('SELECT isActive FROM apiKeys WHERE id = ?').get(FIXTURE_API_KEY.id)).toEqual({ isActive: 0 })
    expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), `[SocketAuthority] API key ${FIXTURE_API_KEY.id} is expired - deactivated`)
    expect(await tokens.verifySocketToken(FIXTURE_API_KEY.token)).toEqual({ message: 'Invalid API key' })
  })

  test('an expired access token is reported expired', async () => {
    const { tokens, secret, user } = await setup()
    expect(await tokens.verifySocketToken(await signed(secret, { userId: user.id, type: 'access' }, now() - 5))).toEqual({ message: 'Token expired' })
  })

  test('an inactive user is an invalid user, through a token or an API key', async () => {
    const { tokens, deps } = await setup()
    deps.sqlite.run("UPDATE users SET isActive = 0 WHERE username IN ('user', 'admin')")
    expect(await tokens.verifySocketToken(legacyTokens.accessToken)).toEqual({ message: 'Invalid user' })
    expect(await tokens.verifySocketToken(FIXTURE_API_KEY.token)).toEqual({ message: 'Invalid user' })
  })

  test('a valid access token, an old non-expiring token and an active API key give the user', async () => {
    const { tokens, deps, user } = await setup()
    const admin = (await deps.users.getByUsername('admin'))!
    expect(await tokens.verifySocketToken(legacyTokens.accessToken)).toEqual({ user })
    expect(await tokens.verifySocketToken(legacyTokens.oldNoExpToken)).toEqual({ user })
    expect(await tokens.verifySocketToken(FIXTURE_API_KEY.token)).toEqual({ user: admin })
  })
})

describe('verifyAccessToken logs the API key deactivation as legacy jwtAuthCheck', () => {
  test('expired API key', async () => {
    const { tokens, secret } = await setup()
    await tokens.verifyAccessToken(await signed(secret, { keyId: FIXTURE_API_KEY.id, name: 'contract-key', type: 'api' }, now() - 10))
    expect(logs.info).toHaveBeenCalledWith(logPrefix('INFO'), `[TokenManager] API key ${FIXTURE_API_KEY.id} is expired - deactivated`)
  })
})
