import { randomBytes } from 'node:crypto'
import { and, eq, ne, or, type SQL } from 'drizzle-orm'
import { compactVerify, errors, SignJWT } from 'jose'
import type { AppConfig } from '../config'
import { logger } from '../lib/logger'
import type { Db } from '../db'
import { apiKeys, sessions, type UserRow } from '../db/schema'
import type { SettingsService } from './settings'
import type { UserService } from './users'

export interface Tokens {
  accessToken: string
  refreshToken: string
}
export type RefreshResult = (Tokens & { user: UserRow }) | { error: string }
export type AuthedUser = UserRow & { isOldToken?: true }
export type SocketAuthFailure = 'Invalid token' | 'Invalid API key' | 'API key expired' | 'Token expired' | 'Invalid user'
/** What a session records about the client; the route reads these from the request. */
export interface ClientInfo {
  ip: string | null
  userAgent?: string
}

type Payload = Record<string, any>

// jsonwebtoken's default for a string secret.
const ALGORITHMS = ['HS256', 'HS384', 'HS512']
const nowSeconds = () => Math.floor(Date.now() / 1000)

/**
 * Ported from legacy `TokenManager`: JWT secret, access/refresh tokens, sessions, refresh rotation with a grace period,
 * and the api-key branch of `jwtAuthCheck`. Secrets and tokens are never logged.
 * Every write runs in an immediate transaction (R10, PORTING step 6).
 */
export class TokenService {
  private secret: Uint8Array | null = null

  constructor(private readonly deps: { config: AppConfig; db: Db; settings: SettingsService; users: UserService }) {}

  /** Legacy `initTokenSecret`: JWT_SECRET_KEY, else the stored secret, else generate (256 random bytes, base64) and store it. */
  async init(): Promise<void> {
    const { config, settings } = this.deps
    let secret: string
    if (config.jwtSecretKey) {
      secret = config.jwtSecretKey
    } else if (!settings.serverSettings.tokenSecret) {
      secret = randomBytes(256).toString('base64')
      settings.serverSettings.tokenSecret = secret
      await settings.save()
    } else {
      secret = settings.serverSettings.tokenSecret
    }
    this.secret = new TextEncoder().encode(secret)
  }

  private get key(): Uint8Array {
    if (!this.secret) throw new Error('TokenService.init() has not run')
    return this.secret
  }

  /** Signature check only, like `jwt.verify(..., { ignoreExpiration: true })`: callers look at `exp` themselves. */
  private async decode(token: string): Promise<Payload | null> {
    try {
      const { payload } = await compactVerify(token, this.key, { algorithms: ALGORITHMS })
      const claims = JSON.parse(new TextDecoder().decode(payload))
      return claims !== null && typeof claims === 'object' && !Array.isArray(claims) ? claims : null
    } catch (error) {
      // A bad token is a JOSE error or unparsable JSON; anything else (e.g. init() never ran) is a bug and must surface.
      if (error instanceof errors.JOSEError || error instanceof SyntaxError) return null
      throw error
    }
  }

  private sign(payload: Payload, expiresInSeconds?: number): Promise<string> {
    const jwt = new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt()
    if (expiresInSeconds !== undefined) jwt.setExpirationTime(nowSeconds() + expiresInSeconds)
    return jwt.sign(this.key)
  }

  /** Legacy `generateAccessToken`: the old non-expiring token stored on `users.token` (deprecated, still sent to clients). */
  generateAccessToken(user: { id: string; username: string | null }): Promise<string> {
    return this.sign({ userId: user.id, username: user.username })
  }

  /** Legacy `ApiKey.generateApiKey`: `{ keyId, name, type: 'api' }`, expiring after `expiresIn` seconds when given. Shown once, never stored or logged. */
  generateApiKey(keyId: string, name: string, expiresIn?: number): Promise<string> {
    return this.sign({ keyId, name, type: 'api' }, expiresIn && expiresIn > 0 ? expiresIn : undefined)
  }

  generateTempAccessToken(user: { id: string; username: string | null }): Promise<string> {
    return this.sign({ userId: user.id, username: user.username, jti: crypto.randomUUID(), type: 'access' }, this.deps.config.accessTokenExpiry)
  }

  private generateRefreshToken(user: { id: string; username: string | null }): Promise<string> {
    return this.sign({ userId: user.id, username: user.username, jti: crypto.randomUUID(), type: 'refresh' }, this.deps.config.refreshTokenExpiry)
  }

  /**
   * The api-key branch legacy `jwtAuthCheck` and `SocketAuthority.authenticateSocket` both run: the key's user (null when gone),
   * or why the key fails. An expired key is switched off for good; `logPrefix` names the legacy caller in that log line.
   */
  private async apiKeyUser(payload: Payload, logPrefix: string): Promise<{ user: UserRow | null } | { message: 'Invalid API key' | 'API key expired' }> {
    const { db, users } = this.deps
    const apiKeyId = typeof payload.keyId === 'string' ? payload.keyId : null
    const apiKey = apiKeyId ? (await db.select().from(apiKeys).where(eq(apiKeys.id, apiKeyId)).limit(1))[0] : undefined
    if (!apiKey?.isActive) return { message: 'Invalid API key' }
    if (payload.exp && payload.exp < Date.now() / 1000) {
      db.transaction((tx) => tx.update(apiKeys).set({ isActive: false, updatedAt: new Date() }).where(eq(apiKeys.id, apiKey.id)).run(), { behavior: 'immediate' })
      logger.info(`${logPrefix} API key ${apiKey.id} is expired - deactivated`)
      return { message: 'API key expired' }
    }
    return { user: await users.getById(apiKey.userId) }
  }

  /** Legacy `jwtAuthCheck`: the user a bearer/`?token=` credential stands for, or null. */
  async verifyAccessToken(token: string): Promise<AuthedUser | null> {
    const payload = await this.decode(token)
    if (!payload) return null

    if (payload.type === 'api') {
      const result = await this.apiKeyUser(payload, '[TokenManager]')
      return 'user' in result && result.user?.isActive ? result.user : null
    }

    // Refresh tokens only work at /auth/refresh.
    if (!payload.userId || payload.type === 'refresh') return null
    if (payload.exp && payload.exp < Date.now() / 1000) return null
    const user = await this.deps.users.getByIdOrOldId(payload.userId)
    if (!user?.isActive) return null
    // Legacy flags tokens with no expiry so clients can tell their user to re-login.
    return payload.exp ? user : { ...user, isOldToken: true }
  }

  /** Legacy `SocketAuthority.authenticateSocket` checks (`SocketAuthority.js:273-331`), in that order, with its log lines; an expired API key is deactivated as `verifyAccessToken` does. */
  async verifySocketToken(token: unknown): Promise<{ user: UserRow } | { message: SocketAuthFailure }> {
    const payload = typeof token === 'string' ? await this.decode(token) : null
    if (!payload) {
      logger.error('Cannot validate socket - invalid token')
      return { message: 'Invalid token' }
    }

    let user: UserRow | null
    if (payload.type === 'api') {
      const result = await this.apiKeyUser(payload, '[SocketAuthority]')
      if ('message' in result) {
        if (result.message === 'Invalid API key') logger.error('Cannot validate socket - API key not found or inactive')
        return result
      }
      user = result.user
      if (!user) {
        logger.error('Cannot validate socket - user not found for API key')
        return { message: 'Invalid API key' }
      }
    } else {
      if (!payload.userId || payload.type === 'refresh') {
        logger.error('Cannot validate socket - invalid token')
        return { message: 'Invalid token' }
      }
      if (payload.exp && payload.exp < Date.now() / 1000) {
        logger.error('Cannot validate socket - token expired')
        return { message: 'Token expired' }
      }
      user = await this.deps.users.getByIdOrOldId(payload.userId)
      if (!user) {
        logger.error('Cannot validate socket - invalid token')
        return { message: 'Invalid token' }
      }
    }

    if (!user.isActive) {
      logger.error('Cannot validate socket - user is not active')
      return { message: 'Invalid user' }
    }
    return { user }
  }

  /**
   * Brief signature was `(user, req)`; it takes the already-extracted `ClientInfo` instead so no Express/Hono request
   * leaks into the service. Callers (login route, Task 9, OIDC later) build it with `getClientIp` and the user-agent.
   */
  async createSessionTokens(user: UserRow, client: ClientInfo): Promise<Tokens> {
    const accessToken = await this.generateTempAccessToken(user)
    const refreshToken = await this.generateRefreshToken(user)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + this.deps.config.refreshTokenExpiry * 1000)
    this.deps.db.transaction(
      (tx) =>
        tx
          .insert(sessions)
          .values({ id: crypto.randomUUID(), userId: user.id, ipAddress: client.ip, userAgent: client.userAgent ?? null, refreshToken, expiresAt, createdAt: now, updatedAt: now })
          .run(),
      { behavior: 'immediate' }
    )
    return { accessToken, refreshToken }
  }

  private findSession(refreshToken: string) {
    return this.deps.db
      .select()
      .from(sessions)
      .where(or(eq(sessions.refreshToken, refreshToken), eq(sessions.lastRefreshToken, refreshToken)))
      .limit(1)
      .get()
  }

  private destroySessionsWhere(where: SQL): void {
    this.deps.db.transaction((tx) => tx.delete(sessions).where(where).run(), { behavior: 'immediate' })
  }

  /** Legacy `handleRefreshToken` (+ `rotateTokensForSession`). Errors are the strings legacy sends as `{ error }`. */
  async rotateRefreshToken(refreshToken: string): Promise<RefreshResult> {
    const decoded = await this.decode(refreshToken)
    if (!decoded) return { error: 'Invalid refresh token' }
    if (decoded.exp && decoded.exp <= nowSeconds()) {
      this.destroySessionsWhere(eq(sessions.refreshToken, refreshToken))
      return { error: 'Refresh token expired' }
    }
    if (decoded.type !== 'refresh') return { error: 'Invalid token type' }

    const session = this.findSession(refreshToken)
    if (!session) return { error: 'Invalid refresh token' }

    let isGracePeriod = false
    if (session.refreshToken !== refreshToken) {
      // matched lastRefreshToken
      if (session.lastRefreshTokenExpiresAt && session.lastRefreshTokenExpiresAt > new Date()) isGracePeriod = true
      else return { error: 'Invalid refresh token' }
    } else if (session.expiresAt < new Date()) {
      this.destroySessionsWhere(eq(sessions.id, session.id))
      return { error: 'Refresh token expired' }
    }

    const user = await this.deps.users.getById(decoded.userId)
    if (!user?.isActive) return { error: 'User not found or inactive' }

    // Retry inside the grace window: hand back the token already rotated to, rotate nothing.
    if (isGracePeriod) return { accessToken: await this.generateTempAccessToken(user), refreshToken: session.refreshToken, user }

    const accessToken = await this.generateTempAccessToken(user)
    const newRefreshToken = await this.generateRefreshToken(user)
    const now = Date.now()
    const nextRefreshToken = this.deps.db.transaction(
      (tx) => {
        // Only update if the row still holds the token we read; otherwise a concurrent refresh won and we reuse its token.
        const updated = tx
          .update(sessions)
          .set({
            refreshToken: newRefreshToken,
            expiresAt: new Date(now + this.deps.config.refreshTokenExpiry * 1000),
            lastRefreshToken: refreshToken,
            lastRefreshTokenExpiresAt: new Date(now + this.deps.config.refreshTokenGracePeriod * 1000),
            updatedAt: new Date(now)
          })
          .where(and(eq(sessions.id, session.id), eq(sessions.refreshToken, refreshToken)))
          .returning({ id: sessions.id })
          .all()
        if (updated.length > 0) return newRefreshToken
        // A missing row means a logout deleted the session meanwhile: legacy then fails and answers 'Invalid refresh token'.
        return tx.select({ refreshToken: sessions.refreshToken }).from(sessions).where(eq(sessions.id, session.id)).get()?.refreshToken ?? null
      },
      { behavior: 'immediate' }
    )
    if (!nextRefreshToken) return { error: 'Invalid refresh token' }
    return { accessToken, refreshToken: nextRefreshToken, user }
  }

  /**
   * Legacy `invalidateJwtSessionsForUser` (`TokenManager.js:467-506`, after a password or username change). When the acting user
   * is `user` and `refreshToken` is one of its sessions (current or previous token), that session is rotated without a grace
   * token and every other session of the user is deleted; the route sets the new refresh cookie. Otherwise every session of the
   * user is deleted and the result is null. `client` is unused: legacy's rotation records no client details.
   */
  async invalidateJwtSessionsForUser(user: UserRow, currentUserId: string, refreshToken: string | undefined, _client: ClientInfo): Promise<Tokens | null> {
    const { db, config } = this.deps
    if (currentUserId === user.id && refreshToken) {
      const session = db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, user.id), or(eq(sessions.refreshToken, refreshToken), eq(sessions.lastRefreshToken, refreshToken))))
        .limit(1)
        .get()
      if (session) {
        const accessToken = await this.generateTempAccessToken(user)
        const newRefreshToken = await this.generateRefreshToken(user)
        const now = Date.now()
        const nextRefreshToken = db.transaction(
          (tx) => {
            // Legacy `rotateTokensForSession(..., gracePeriod = false)`: only if the row still holds the token read above.
            const updated = tx
              .update(sessions)
              .set({ refreshToken: newRefreshToken, expiresAt: new Date(now + config.refreshTokenExpiry * 1000), lastRefreshToken: null, lastRefreshTokenExpiresAt: null, updatedAt: new Date(now) })
              .where(and(eq(sessions.id, session.id), eq(sessions.refreshToken, session.refreshToken!)))
              .returning({ id: sessions.id })
              .all()
            const token = updated.length > 0 ? newRefreshToken : tx.select({ refreshToken: sessions.refreshToken }).from(sessions).where(eq(sessions.id, session.id)).get()?.refreshToken
            tx.delete(sessions).where(and(ne(sessions.id, session.id), eq(sessions.userId, user.id))).run()
            return token ?? null
          },
          { behavior: 'immediate' }
        )
        // A concurrent logout deleted the row: legacy would throw reading it; every other session is gone already.
        if (nextRefreshToken) return { accessToken, refreshToken: nextRefreshToken }
      } else {
        logger.error('[TokenManager] No session found to rotate tokens')
      }
    }
    this.destroySessionsWhere(eq(sessions.userId, user.id))
    return null
  }

  async invalidateUserSessions(userId: string): Promise<void> {
    this.destroySessionsWhere(eq(sessions.userId, userId))
  }

  /** Logout: drop the session holding this refresh token. */
  async invalidateRefreshToken(refreshToken: string): Promise<void> {
    this.destroySessionsWhere(eq(sessions.refreshToken, refreshToken))
  }

  /** Logout with `?allDevices=1`: drop every session of the user this token belongs to. */
  async invalidateAllSessionsForRefreshToken(refreshToken: string): Promise<void> {
    const session = this.findSession(refreshToken)
    if (session) this.destroySessionsWhere(eq(sessions.userId, session.userId))
  }
}
