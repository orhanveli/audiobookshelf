import { count, eq, inArray } from 'drizzle-orm'
import type { Db } from '../../db'
import type { UserPermissions } from '../../db/json-types'
import { parseSequelizeBool } from '../../db/types'
import { books, playbackSessions, playlists, podcastEpisodes, podcasts, users, type UserRow } from '../../db/schema'
import { hashPassword } from '../../auth/password'
import { logger } from '../../lib/logger'
import { loadUserMediaProgress, userToOldJSONForBrowser } from '../../serializers/user'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import { playbackSessionToJSON } from '../../serializers/playback-session'
import type { ClientInfo, TokenService, Tokens } from '../tokens'
import { defaultPermissions } from '../users'
import type { ListeningService } from './listening'

type Body = Record<string, any>
type Result<T> = T | { status: 400 | 403; error?: string }

/** Legacy `User.accountTypes`: root is excluded, there can only be one. */
const ACCOUNT_TYPES = ['admin', 'user', 'guest']
const KEYS_THAT_CANNOT_BE_UPDATED = ['id', 'pash', 'token', 'extraData', 'bookmarks']

/** Legacy `Array.isArray(v) && every string`, else the value is dropped with a warning. */
function stringList(value: unknown, action: string, name: string): string[] | null {
  if (value && (!Array.isArray(value) || value.some((v) => typeof v !== 'string'))) {
    logger.warn(`[UserController] ${action}: Invalid ${name} value: ${value}`)
    return null
  }
  return (value as string[] | undefined) || null
}

/**
 * Legacy `UserController` (`/users`): admin user management. Writes run in immediate transactions (R10); passwords and tokens
 * are never logged.
 */
export class UsersAdminService {
  constructor(private readonly deps: { db: Db; tokens: TokenService; listening: ListeningService }) {}

  /** Legacy `checkUserExistsWithUsername`: an exact (case-sensitive) match. */
  private usernameTaken(username: string): boolean {
    return this.deps.db.select({ n: count() }).from(users).where(eq(users.username, username)).get()!.n > 0
  }

  /** `user.toOldJSONForBrowser(hideRootToken)`, progress read from the table (porting/users-auth.md, M2). */
  async browserJson(user: UserRow, hideRootToken = false) {
    return userToOldJSONForBrowser(user, await loadUserMediaProgress(this.deps, user.id), hideRootToken)
  }

  /** Legacy `findAll`: every user, minimal; `latestSession` adds each one's newest playback session. */
  async list(hideRootToken: boolean, includeLatestSession: boolean) {
    const all = await this.deps.db.select().from(users)
    const list = all.map((u) => userToOldJSONForBrowser(u, [], hideRootToken, true))
    if (includeLatestSession) {
      for (const user of list) {
        const latest = (await this.deps.listening.getUserListeningSessions(user.id))[0]
        user.latestSession = latest ? playbackSessionToJSON(latest) : null
      }
    }
    return list
  }

  /** Legacy `findOne`: the user with its progress, each with the title, cover and update time of its book or podcast. */
  async findOne(user: UserRow, hideRootToken: boolean) {
    const { db } = this.deps
    const progress = await loadUserMediaProgress(this.deps, user.id)
    const bookIds = progress.filter((p) => p.mediaItemType === 'book').map((p) => p.mediaItemId!)
    const episodeIds = progress.filter((p) => p.mediaItemType === 'podcastEpisode').map((p) => p.mediaItemId!)
    const bookRows = bookIds.length ? await db.select({ id: books.id, title: books.title, coverPath: books.coverPath, updatedAt: books.updatedAt }).from(books).where(inArray(books.id, bookIds)) : []
    const episodeRows = episodeIds.length
      ? await db
          .select({ id: podcastEpisodes.id, title: podcastEpisodes.title, podcastTitle: podcasts.title, coverPath: podcasts.coverPath, updatedAt: podcasts.updatedAt, podcastId: podcasts.id })
          .from(podcastEpisodes)
          .leftJoin(podcasts, eq(podcasts.id, podcastEpisodes.podcastId))
          .where(inArray(podcastEpisodes.id, episodeIds))
      : []
    const json = userToOldJSONForBrowser(user, progress, hideRootToken)
    json.mediaProgress = progress.map((mp) => {
      const old: Record<string, unknown> = mediaProgressToOldJSON(mp)
      if (mp.mediaItemType === 'book') {
        const book = bookRows.find((b) => b.id === mp.mediaItemId)
        old.displayTitle = book?.title
        if (book) {
          old.coverPath = book.coverPath
          old.mediaUpdatedAt = book.updatedAt
        }
      } else if (mp.mediaItemType === 'podcastEpisode') {
        const episode = episodeRows.find((e) => e.id === mp.mediaItemId)
        old.displayTitle = episode?.title
        // Without its podcast row legacy reads the episode's own coverPath and updatedAt, which it did not load: nothing is added.
        if (episode?.podcastId) {
          old.displaySubtitle = episode.podcastTitle
          old.coverPath = episode.coverPath
          old.mediaUpdatedAt = episode.updatedAt
        }
      }
      return old
    })
    return json
  }

  /** Legacy `create`. Never logs the password. */
  async create(body: Body): Promise<Result<{ user: UserRow }>> {
    const { db, tokens } = this.deps
    if (!body.username || !body.password || typeof body.username !== 'string' || typeof body.password !== 'string') {
      return { status: 400, error: 'Username and password are required' }
    }
    if (body.type && !ACCOUNT_TYPES.includes(body.type)) return { status: 400, error: 'Invalid account type' }
    if (this.usernameTaken(body.username)) return { status: 400, error: 'Username already taken' }

    const id = crypto.randomUUID()
    const pash = await hashPassword(body.password)
    const token = await tokens.generateAccessToken({ id, username: body.username })
    const type: string = body.type || 'user'

    // librariesAccessible and itemTagsSelected can be on the body or on body.permissions (old and new model).
    const librariesAccessible = stringList(body.librariesAccessible || body.permissions?.librariesAccessible, 'create', 'librariesAccessible')
    const itemTagsSelected = stringList(body.itemTagsSelected || body.permissions?.itemTagsSelected, 'create', 'itemTagsSelected')
    if (body.permissions?.itemTagsSelected || body.permissions?.librariesAccessible) {
      delete body.permissions.itemTagsSelected
      delete body.permissions.librariesAccessible
    }
    const permissions: Record<string, unknown> = { ...defaultPermissions(type) }
    if (body.permissions && typeof body.permissions === 'object') {
      for (const key in body.permissions) {
        if (permissions[key] === undefined) logger.warn(`[UserController] create: Invalid permission key: ${key}`)
        else if (typeof body.permissions[key] !== 'boolean') logger.warn(`[UserController] create: Invalid permission value for key ${key}. Should be boolean`)
        else permissions[key] = body.permissions[key]
      }
    }
    permissions.itemTagsSelected = itemTagsSelected || []
    permissions.librariesAccessible = librariesAccessible || []

    const now = new Date()
    const user: UserRow = {
      id,
      username: body.username,
      email: typeof body.email === 'string' ? body.email : null,
      pash,
      type,
      token,
      isActive: !!body.isActive,
      isLocked: false, // Sequelize model default
      lastSeen: null,
      permissions: permissions as unknown as UserPermissions,
      bookmarks: [],
      extraData: { seriesHideFromContinueListening: [] },
      createdAt: now,
      updatedAt: now
    }
    db.transaction((tx) => tx.insert(users).values(user).run(), { behavior: 'immediate' })
    return { user }
  }

  /**
   * Legacy `update` by `actor`. `refreshToken` and `client` are the request's, for `invalidateJwtSessionsForUser` on a username
   * or password change; `tokens` are set when the actor's own session was rotated (the route sets the cookie).
   */
  async update(user: UserRow, body: Body, actor: UserRow, refreshToken: string | undefined, client: ClientInfo): Promise<Result<{ user: UserRow; hasUpdates: boolean; tokens: Tokens | null }>> {
    if (user.type === 'root' && actor.type !== 'root') {
      logger.error(`[UserController] Admin user "${actor.username}" attempted to update root user`)
      return { status: 403 }
    } else if (user.type === 'root') {
      // Root user cannot update type
      delete body.type
    }

    for (const key of KEYS_THAT_CANNOT_BE_UPDATED) {
      if (body[key] !== undefined) return { status: 400, error: `Key "${key}" cannot be updated` }
    }
    if (body.email && typeof body.email !== 'string') return { status: 400, error: 'Invalid email' }
    if (body.username && typeof body.username !== 'string') return { status: 400, error: 'Invalid username' }
    // Security fix (P2-R30): legacy hashes a non-string password to null and saves it, clearing the password.
    if (body.password && typeof body.password !== 'string') return { status: 400, error: 'Invalid password' }
    if (body.type && !ACCOUNT_TYPES.includes(body.type)) return { status: 400, error: 'Invalid account type' }
    if (body.permissions && typeof body.permissions !== 'object') return { status: 400, error: 'Invalid permissions' }

    const next: UserRow = { ...user }
    let hasUpdates = false
    let shouldUpdateToken = false
    let shouldInvalidateJwtSessions = false
    // When changing username create a new API token
    if (body.username && body.username !== user.username) {
      if (this.usernameTaken(body.username)) return { status: 400, error: 'Username already taken' }
      next.username = body.username
      shouldUpdateToken = true
      shouldInvalidateJwtSessions = true
      hasUpdates = true
    }
    if (body.password) {
      next.pash = await hashPassword(body.password)
      shouldInvalidateJwtSessions = true
      hasUpdates = true
    }

    let hasPermissionsUpdates = false
    const librariesAccessible = stringList(body.librariesAccessible || body.permissions?.librariesAccessible, 'update', 'librariesAccessible')
    const itemTagsSelected = stringList(body.itemTagsSelected || body.permissions?.itemTagsSelected, 'update', 'itemTagsSelected')
    if (body.permissions?.itemTagsSelected || body.permissions?.librariesAccessible) {
      delete body.permissions.itemTagsSelected
      delete body.permissions.librariesAccessible
    }
    let permissions: Record<string, unknown> | undefined
    if (body.permissions && typeof body.permissions === 'object') {
      permissions = { ...user.permissions }
      const defaults: Record<string, unknown> = { ...defaultPermissions(body.type || user.type || 'user') }
      for (const key in body.permissions) {
        // Check that the key is a valid permission key or is included in the default permissions
        if (permissions[key] === undefined && defaults[key] === undefined) logger.warn(`[UserController] update: Invalid permission key: ${key}`)
        else if (typeof body.permissions[key] !== 'boolean') logger.warn(`[UserController] update: Invalid permission value for key ${key}. Should be boolean`)
        else if (permissions[key] !== body.permissions[key]) {
          permissions[key] = body.permissions[key]
          hasPermissionsUpdates = true
        }
      }
      // `?.`: legacy throws on a row without these lists and the process exits (porting/users-auth.md).
      if (itemTagsSelected && itemTagsSelected.join(',') !== user.permissions?.itemTagsSelected?.join(',')) {
        permissions.itemTagsSelected = itemTagsSelected
        hasPermissionsUpdates = true
      }
      if (librariesAccessible && librariesAccessible.join(',') !== user.permissions?.librariesAccessible?.join(',')) {
        permissions.librariesAccessible = librariesAccessible
        hasPermissionsUpdates = true
      }
    }
    if (hasPermissionsUpdates) {
      next.permissions = permissions as Partial<UserPermissions>
      hasUpdates = true
    }

    if (body.email && body.email !== user.email) {
      next.email = body.email
      hasUpdates = true
    }
    if (body.type && body.type !== user.type) {
      next.type = body.type
      hasUpdates = true
    }
    if (body.isActive !== undefined && !!body.isActive !== user.isActive) {
      // Sequelize BOOLEAN `_sanitize` on `set`; what the column then stores is the shared `sequelizeBool` writer's (P2-R33).
      next.isActive = parseSequelizeBool(body.isActive) as boolean
      hasUpdates = true
    }
    if (body.lastSeen && typeof body.lastSeen === 'number') {
      next.lastSeen = new Date(body.lastSeen)
      hasUpdates = true
    }

    let tokens: Tokens | null = null
    if (hasUpdates) {
      if (shouldUpdateToken) {
        next.token = await this.deps.tokens.generateAccessToken(next)
        logger.info(`[UserController] User ${next.username} has generated a new api token`)
      }
      if (shouldInvalidateJwtSessions) {
        tokens = await this.deps.tokens.invalidateJwtSessionsForUser(next, actor.id, refreshToken, client)
        // Admins changing their own password should use MeController.updatePassword: this endpoint does not return tokens.
        if (tokens) logger.info(`[UserController] Invalidated JWT sessions for user ${next.username} and rotated tokens for current session`)
        else logger.info(`[UserController] Invalidated JWT sessions for user ${next.username}`)
      }
      // Legacy `user.save()` writes, and stamps updatedAt, only when a set value changed (lodash isEqual; DATE._isChanged by time):
      // e.g. `isActive: 'false'` on an inactive user or an equal `lastSeen` still emits and answers, but writes nothing.
      if ((Object.keys(next) as Array<keyof UserRow>).some((key) => !Bun.deepEquals(next[key], user[key]))) {
        next.updatedAt = new Date()
        const { id, ...fields } = next
        this.deps.db.transaction((tx) => tx.update(users).set(fields).where(eq(users.id, id)).run(), { behavior: 'immediate' })
      }
    }
    return { user: next, hasUpdates, tokens }
  }

  /** Legacy `delete` after its self and root checks: drops the user's playlists, detaches its playback sessions, deletes it. */
  delete(user: UserRow): void {
    const sessionsUpdated = this.deps.db.transaction(
      (tx) => {
        tx.delete(playlists).where(eq(playlists.userId, user.id)).run()
        // Sequelize's Model.update stamps updatedAt.
        const updated = tx.update(playbackSessions).set({ userId: null, updatedAt: new Date() }).where(eq(playbackSessions.userId, user.id)).returning({ id: playbackSessions.id }).all()
        tx.delete(users).where(eq(users.id, user.id)).run()
        return updated.length
      },
      { behavior: 'immediate' }
    )
    logger.info(`[UserController] Updated ${sessionsUpdated} playback sessions to remove user id`)
  }

  /** Legacy `unlinkFromOpenID`: false when the user was not linked (nothing written). */
  unlinkFromOpenID(user: UserRow): boolean {
    logger.debug(`[UserController] Unlinking user "${user.username}" from OpenID with sub "${user.extraData?.authOpenIDSub || null}"`)
    if (!user.extraData?.authOpenIDSub) return false
    user.extraData = { ...user.extraData, authOpenIDSub: null }
    user.updatedAt = new Date()
    const { extraData, updatedAt } = user
    this.deps.db.transaction((tx) => tx.update(users).set({ extraData, updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
    return true
  }
}
