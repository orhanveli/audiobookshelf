import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../../db'
import { apiKeys, users, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import { apiKeyToJSON, createdApiKeyToJSON, type ApiKeyUserRef } from '../../serializers/api-key'
import type { TokenService } from '../tokens'

type Body = Record<string, any>
/** A bare `res.sendStatus(status)` or the JSON body. */
type Result<T> = { status: 400 | 403 | 404 } | T

/** Legacy `ApiKeyController` (admin or up; the route checks that). The secret is returned once, by `create`, and never logged. */
export class ApiKeysService {
  constructor(private readonly deps: { db: Db; tokens: TokenService }) {}

  private async userRefs(ids: Array<string | null>): Promise<Map<string, ApiKeyUserRef>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))]
    const rows = wanted.length ? await this.deps.db.select({ id: users.id, username: users.username, type: users.type }).from(users).where(inArray(users.id, wanted)) : []
    return new Map(rows.map((r) => [r.id, r]))
  }

  private getUser(id: string): UserRow | undefined {
    return this.deps.db.select().from(users).where(eq(users.id, id)).get()
  }

  /** Legacy `getAll`: every key with its `user` and `createdByUser` (`id`, `username`, `type`). No ORDER BY: table order. */
  async list() {
    const keys = await this.deps.db.select().from(apiKeys)
    const refs = await this.userRefs(keys.flatMap((k) => [k.userId, k.createdByUserId]))
    const ref = (id: string | null) => (id && refs.get(id)) || null
    return keys.map((k) => apiKeyToJSON(k, ref(k.userId), ref(k.createdByUserId)))
  }

  /** Legacy `create` by `actor`: `{ apiKey: { apiKey: <secret>, ...key } }`. */
  async create(body: Body, actor: UserRow): Promise<Result<{ apiKey: Record<string, unknown> }>> {
    if (!body.name || typeof body.name !== 'string') {
      logger.warn(`[ApiKeyController] create: Invalid name: ${body.name}`)
      return { status: 400 }
    }
    if (body.expiresIn && (typeof body.expiresIn !== 'number' || body.expiresIn <= 0)) {
      logger.warn(`[ApiKeyController] create: Invalid expiresIn: ${body.expiresIn}`)
      return { status: 400 }
    }
    if (!body.userId || typeof body.userId !== 'string') {
      logger.warn(`[ApiKeyController] create: Invalid userId: ${body.userId}`)
      return { status: 400 }
    }
    const user = this.getUser(body.userId)
    if (!user) {
      logger.warn(`[ApiKeyController] create: User not found: ${body.userId}`)
      return { status: 400 }
    }
    if (user.type === 'root' && actor.type !== 'root') {
      logger.warn('[ApiKeyController] create: Root user API key cannot be created by non-root user')
      return { status: 403 }
    }

    const id = crypto.randomUUID() // the key id goes into the JWT
    const secret = await this.deps.tokens.generateApiKey(id, body.name, body.expiresIn)
    const now = new Date()
    const key = {
      id,
      name: body.name,
      description: null,
      expiresAt: body.expiresIn ? new Date(now.getTime() + body.expiresIn * 1000) : null,
      lastUsedAt: null,
      isActive: !!body.isActive,
      permissions: null,
      createdAt: now,
      updatedAt: now,
      userId: body.userId,
      createdByUserId: actor.id
    }
    this.deps.db.transaction((tx) => tx.insert(apiKeys).values(key).run(), { behavior: 'immediate' })
    logger.info(`[ApiKeyController] Created API key "${key.name}"`)
    // Actual key only shown to the user on creation
    return { apiKey: { apiKey: secret, ...createdApiKeyToJSON(key, { id: user.id, username: user.username, type: user.type }) } }
  }

  /** Legacy `update`: only `userId` and `isActive` can change (name and expiry are in the JWT). */
  async update(id: string, body: Body, actor: UserRow): Promise<Result<{ apiKey: Record<string, unknown> }>> {
    const key = this.deps.db.select().from(apiKeys).where(eq(apiKeys.id, id)).get()
    if (!key) return { status: 404 }
    // Legacy reads `apiKey.user.type` unguarded: for a key without its user the handler throws and the process exits (porting/users-auth.md).
    const owner = key.userId ? this.getUser(key.userId) : undefined
    if (!owner) return { status: 404 }
    // Only root user can update root user API keys
    if (owner.type === 'root' && actor.type !== 'root') {
      logger.warn('[ApiKeyController] update: Root user API key cannot be updated by non-root user')
      return { status: 403 }
    }

    const next = { ...key }
    let hasUpdates = false
    if (body.userId !== undefined) {
      if (typeof body.userId !== 'string') {
        logger.warn(`[ApiKeyController] update: Invalid userId: ${body.userId}`)
        return { status: 400 }
      }
      const user = this.getUser(body.userId)
      if (!user) {
        logger.warn(`[ApiKeyController] update: User not found: ${body.userId}`)
        return { status: 400 }
      }
      if (user.type === 'root' && actor.type !== 'root') {
        logger.warn('[ApiKeyController] update: Root user API key cannot be created by non-root user')
        return { status: 403 }
      }
      if (key.userId !== body.userId) {
        next.userId = body.userId
        hasUpdates = true
      }
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') return { status: 400 }
      if (key.isActive !== body.isActive) {
        next.isActive = body.isActive
        hasUpdates = true
      }
    }

    if (hasUpdates) {
      next.updatedAt = new Date()
      this.deps.db.transaction((tx) => tx.update(apiKeys).set({ userId: next.userId, isActive: next.isActive, updatedAt: next.updatedAt }).where(eq(apiKeys.id, id)).run(), { behavior: 'immediate' })
      logger.info(`[ApiKeyController] Updated API key "${key.name}"`)
    } else {
      logger.info(`[ApiKeyController] No updates needed to API key "${key.name}"`)
    }
    // Security fix (porting/users-auth.md): legacy answers the whole user row here when nothing changed; always id, username, type.
    const user = (await this.userRefs([next.userId])).get(next.userId!) ?? null
    return { apiKey: apiKeyToJSON(next, user) }
  }

  /** Legacy `delete`: no root check (a legacy quirk, pinned by a contract case). False when there is no such key. */
  delete(id: string): boolean {
    const deleted = this.deps.db.transaction((tx) => tx.delete(apiKeys).where(eq(apiKeys.id, id)).returning({ name: apiKeys.name }).all(), { behavior: 'immediate' })
    if (!deleted.length) return false
    logger.info(`[ApiKeyController] Deleted API key "${deleted[0]!.name}"`)
    return true
  }
}
