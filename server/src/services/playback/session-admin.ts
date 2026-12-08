import { asc, count, desc, eq, inArray } from 'drizzle-orm'
import type { Db } from '../../db'
import { devices, playbackSessions, users } from '../../db/schema'
import { logger } from '../../lib/logger'
import { playbackSessionFromRow, playbackSessionToJSON, type OpenPlaybackSession, type PlaybackSessionWithDevice } from '../../serializers/playback-session'

// Legacy `SessionController` reads and deletes of stored sessions (`getAllWithUserData`, `middleware`, `delete`, `batchDelete`).

/** Legacy `toNumber(val, fallback)` (`utils/index.js:168`). */
export const toNumber = (val: unknown, fallback: number | null = 0): number | null => (Number.isNaN(Number(val)) || val === null ? fallback : Number(val))

/** Legacy `isUUID` (`utils/index.js:249`): uuid@8.3.2 `validate` (versions 1-5 and the nil uuid). */
export const isUUID = (str: unknown): str is string => typeof str === 'string' && /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000)$/i.test(str)

const SORT_KEYS = ['displayTitle', 'duration', 'playMethod', 'startTime', 'currentTime', 'timeListening', 'updatedAt', 'createdAt'] as const
type SortKey = (typeof SORT_KEYS)[number]

/** Legacy `GET /sessions` query: `user`, `sort`, `desc`, `itemsPerPage`, `page` as `req.query` gives them (strings, arrays or objects). */
export interface SessionListQuery {
  user?: unknown
  sort?: unknown
  desc?: unknown
  itemsPerPage?: unknown
  page?: unknown
}

/** Legacy `SessionController.getAllWithUserData` after its admin check: invalid values are logged and replaced. */
export async function listSessions(db: Db, query: SessionListQuery) {
  let userId = query.user as string | null | undefined
  if (userId && !isUUID(userId)) {
    logger.warn(`[SessionController] Invalid "user" query string "${userId}"`)
    userId = null
  }
  let orderKey = (query.sort || 'updatedAt') as SortKey
  if (!SORT_KEYS.includes(orderKey)) {
    logger.warn(`[SessionController] Invalid "sort" query string "${orderKey}" (Must be one of "${SORT_KEYS.join('|')}")`)
    orderKey = 'updatedAt'
  }
  const orderDesc = query.desc === '1'
  let itemsPerPage = toNumber(query.itemsPerPage, 10) || 10
  if (itemsPerPage < 1) {
    logger.warn(`[SessionController] Invalid "itemsPerPage" query string "${itemsPerPage}"`)
    itemsPerPage = 10
  }
  let page = toNumber(query.page, 0)!
  if (page < 0) {
    logger.warn(`[SessionController] Invalid "page" query string "${page}"`)
    page = 0
  }

  const where = userId ? eq(playbackSessions.userId, userId) : undefined
  const column = playbackSessions[orderKey]
  const rows = await db
    .select({ session: playbackSessions, device: devices, user: { id: users.id, username: users.username } })
    .from(playbackSessions)
    .leftJoin(devices, eq(devices.id, playbackSessions.deviceId))
    .leftJoin(users, eq(users.id, playbackSessions.userId))
    .where(where)
    .orderBy(orderDesc ? desc(column) : asc(column))
    .limit(itemsPerPage)
    .offset(itemsPerPage * page)
  const [{ total }] = (await db.select({ total: count() }).from(playbackSessions).where(where)) as [{ total: number }]

  const sessions = rows.map(({ session, device, user }) => {
    const old = playbackSessionFromRow({ ...session, device })
    // Legacy spreads the whole `PlaybackSession` object (not `toJSON`) when the user still exists.
    return user ? { ...old, user: { id: user.id, username: user.username } } : playbackSessionToJSON(old)
  })
  return { total, numPages: Math.ceil(total / itemsPerPage), page, itemsPerPage, sessions, ...(userId ? { userId } : {}) }
}

/** Legacy `Database.getPlaybackSession(id)`: a stored session with its device, as the old object. */
export async function getStoredSession(db: Db, sessionId: string): Promise<OpenPlaybackSession | null> {
  const [row] = await db.select({ session: playbackSessions, device: devices }).from(playbackSessions).leftJoin(devices, eq(devices.id, playbackSessions.deviceId)).where(eq(playbackSessions.id, sessionId)).limit(1)
  return row ? playbackSessionFromRow({ ...row.session, device: row.device } as PlaybackSessionWithDevice) : null
}

/** Legacy `getMinifiedUserObjects`: `{ id, username }` of every user (for `/sessions/open`). */
export const minifiedUsers = (db: Db) => db.select({ id: users.id, username: users.username }).from(users)

/** Legacy `Database.removePlaybackSession(id)`. */
export async function removeStoredSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(playbackSessions).where(eq(playbackSessions.id, sessionId))
}

/** Legacy `playbackSessionModel.destroy({ where: { id: ids } })`: the number of rows removed. */
export async function removeStoredSessions(db: Db, ids: string[]): Promise<number> {
  return (await db.delete(playbackSessions).where(inArray(playbackSessions.id, ids)).returning({ id: playbackSessions.id })).length
}
