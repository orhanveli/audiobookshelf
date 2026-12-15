import { eq, or } from 'drizzle-orm'
import type { Db } from '../../db'
import { checkCanAccessLibraryItem, type AccessCheckedItem } from '../../auth/item-access'
import { books, libraries, libraryItems, mediaItemShares, podcastEpisodes, podcasts, users } from '../../db/schema'
import { parseSequelizeBool } from '../../db/types'
import { isUUID } from '../../lib/legacy-utils'
import { logger } from '../../lib/logger'
import type { PortResult } from '../../ports'
import { mediaItemShareToJSONForClient, type MediaItemShareClientJSON, type NewMediaItemShare } from '../../serializers/media-item-share'
import { bookIncludedAudioFiles } from '../../serializers/book'
import { playbackSessionToJSONForClient, type OpenPlaybackSession } from '../../serializers/playback-session'
import { isPodcastMedia, type BookExpanded, type LibraryItemExpanded, type LibraryItemService } from '../library-items'
import type { ShareRegistry } from '../share-registry'
import type { AuthedUser, ClientInfo } from '../tokens'
import { getDeviceInfo } from './devices'
import { newPlaybackSession, PlayMethod } from './sessions'

// Legacy `controllers/ShareController.js` (and the `ShareManager` session helpers it calls).

export interface ShareDeps {
  db: Db
  shares: ShareRegistry
  libraryItems: LibraryItemService
  routerBasePath: string
}

const SHARE_COOKIE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30

/** What `checkCanAccessLibraryItem` reads of the library item holding a book or a podcast episode (through its podcast). */
async function mediaItemAccessFields(db: Db, mediaItemType: string | null, mediaItemId: string | null): Promise<AccessCheckedItem | undefined> {
  if (!mediaItemId) return undefined
  const row =
    mediaItemType === 'book'
      ? await db.select({ libraryId: libraryItems.libraryId, explicit: books.explicit, tags: books.tags }).from(books).innerJoin(libraryItems, eq(libraryItems.mediaId, books.id)).where(eq(books.id, mediaItemId)).get()
      : mediaItemType === 'podcastEpisode'
        ? await db
            .select({ libraryId: libraryItems.libraryId, explicit: podcasts.explicit, tags: podcasts.tags })
            .from(podcastEpisodes)
            .innerJoin(podcasts, eq(podcasts.id, podcastEpisodes.podcastId))
            .innerJoin(libraryItems, eq(libraryItems.mediaId, podcasts.id))
            .where(eq(podcastEpisodes.id, mediaItemId))
            .get()
        : undefined
  return row && { libraryId: row.libraryId, media: { explicit: row.explicit, tags: row.tags } }
}

/**
 * P2-R51: whether the share's owner may no longer open its item (always when the owner is gone). False when no library item holds
 * the media item (legacy serves what it can).
 */
async function shareHidden(db: Db, shares: ShareRegistry, share: MediaItemShareClientJSON): Promise<boolean> {
  const item = await mediaItemAccessFields(db, share.mediaItemType, share.mediaItemId)
  if (!item) return false
  const ownerId = shares.ownerIdOf(share.id)
  const owner = ownerId ? await db.select().from(users).where(eq(users.id, ownerId)).get() : undefined
  return !owner || !checkCanAccessLibraryItem(owner, item)
}

/** Legacy `createMediaItemShare` after the admin check: the created share's `toJSONForClient()` (201). */
export async function createMediaItemShare({ db, shares }: Pick<ShareDeps, 'db' | 'shares'>, user: AuthedUser, body: Record<string, any>): Promise<PortResult<ReturnType<typeof mediaItemShareToJSONForClient>>> {
  const { slug, expiresAt, mediaItemType, mediaItemId, isDownloadable } = body
  if (!slug?.trim?.() || typeof mediaItemType !== 'string' || typeof mediaItemId !== 'string') return { ok: false, status: 400, message: 'Missing or invalid required fields' }
  // Global isNaN and `<` coerce like legacy (`isNaN(undefined)` is true, so a missing expiresAt is refused).
  if (expiresAt === null || isNaN(expiresAt) || expiresAt < 0) return { ok: false, status: 400, message: 'Invalid expiration date' }
  if (!['book', 'podcastEpisode'].includes(mediaItemType)) return { ok: false, status: 400, message: 'Invalid media item type' }

  try {
    // Check that media item exists
    const table = mediaItemType === 'book' ? books : podcastEpisodes
    const [mediaItem] = await db.select({ id: table.id }).from(table).where(eq(table.id, mediaItemId)).limit(1)
    if (!mediaItem) return { ok: false, status: 404, message: 'Media item not found' }
    // P2-R51 (legacy security bug, fixed): a share publishes the item anonymously, so the admin must be able to open it.
    const accessFields = await mediaItemAccessFields(db, mediaItemType, mediaItemId)
    if (accessFields && !checkCanAccessLibraryItem(user, accessFields)) {
      logger.error(`[ShareController] User "${user.username}" attempted to share ${mediaItemType} "${mediaItemId}" that they don't have access to`)
      return { ok: false, status: 403 }
    }

    // P2-R53: after the 404 and 403 (legacy checks this first), so a restricted admin cannot learn whether an item they may not open is shared.
    // Check if the media item share already exists by slug or mediaItemId
    const [existing] = await db.select().from(mediaItemShares).where(or(eq(mediaItemShares.slug, slug), eq(mediaItemShares.mediaItemId, mediaItemId))).limit(1)
    if (existing) return { ok: false, status: 409, message: existing.mediaItemId === mediaItemId ? 'Item is already shared' : 'Slug is already in use' }

    const now = new Date()
    const share: NewMediaItemShare = {
      id: crypto.randomUUID(),
      slug,
      // Sequelize's DATE turns any other truthy value into `new Date(value)`.
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      mediaItemId,
      mediaItemType,
      userId: user.id,
      // Sequelize's BOOLEAN sanitizer runs on create: 'true'/'false' and 1/0 become booleans, anything else stays as sent
      // ('0', 'yes', 2); undefined stays unset.
      isDownloadable: parseSequelizeBool(isDownloadable),
      pash: null,
      extraData: null,
      createdAt: now,
      updatedAt: now
    }
    // `sequelizeBool` writes an unmapped value as itself, as Sequelize does ('0' is stored as 0).
    await db.insert(mediaItemShares).values({ ...share, isDownloadable: share.isDownloadable as boolean | null | undefined })
    // P2-R33 (legacy security bug, fixed): legacy keeps the sent value in memory, so a share created with '0' stays downloadable
    // until a restart reloads the stored 0. The registry holds what the row stores, so the download is refused at once.
    let tracked = share
    if (share.isDownloadable !== undefined) {
      const [stored] = await db.select({ isDownloadable: mediaItemShares.isDownloadable }).from(mediaItemShares).where(eq(mediaItemShares.id, share.id))
      tracked = { ...share, isDownloadable: stored!.isDownloadable }
    }
    shares.add(tracked)
    return { ok: true, value: mediaItemShareToJSONForClient(share) }
  } catch (error) {
    logger.error(`[ShareController] Failed`, error)
    return { ok: false, status: 500, message: 'Internal server error' }
  }
}

/** Legacy `deleteMediaItemShare` after the admin check (204). */
export async function deleteMediaItemShare({ db, shares }: Pick<ShareDeps, 'db' | 'shares'>, id: string): Promise<PortResult> {
  try {
    const [share] = await db.select({ id: mediaItemShares.id }).from(mediaItemShares).where(eq(mediaItemShares.id, id)).limit(1)
    if (!share) return { ok: false, status: 404, message: 'Media item share not found' }
    await shares.remove(share.id)
    await db.delete(mediaItemShares).where(eq(mediaItemShares.id, share.id))
    return { ok: true, value: undefined }
  } catch (error) {
    logger.error(`[ShareController] Failed`, error)
    return { ok: false, status: 500, message: 'Internal server error' }
  }
}

/** Legacy `MediaItemShare.getMediaItemsLibraryItem`: book shares only, with the library's `coverAspectRatio`. */
async function shareLibraryItem({ db, libraryItems: items }: ShareDeps, mediaItemId: string | null, mediaItemType: string | null): Promise<{ item: LibraryItemExpanded & { media: BookExpanded }; coverAspectRatio: number | null } | null> {
  if (mediaItemType !== 'book' || !mediaItemId) return null
  const [row] = await db.select({ id: libraryItems.id }).from(libraryItems).where(eq(libraryItems.mediaId, mediaItemId)).limit(1)
  const item = row ? await items.getExpandedById(row.id) : null
  if (!item || isPodcastMedia(item.media)) return null
  const [library] = await db.select({ settings: libraries.settings }).from(libraries).where(eq(libraries.id, item.libraryId!)).limit(1)
  return { item: { ...item, media: item.media }, coverAspectRatio: library?.settings?.coverAspectRatio ?? null }
}

/** Legacy `uuid.validate(id) && uuid.version(id) === 4`. */
const isUUIDv4 = (id: string) => isUUID(id) && id[14] === '4'

export interface OpenShareResult {
  result: PortResult<MediaItemShareClientJSON & { playbackSession: ReturnType<typeof playbackSessionToJSONForClient> }>
  /** `res.clearCookie('share_session_id')`: the cookie is not a v4 uuid. */
  clearCookie: boolean
  /** `res.cookie('share_session_id', value, { maxAge, httpOnly: true })`. */
  setCookie: { value: string; maxAgeMs: number } | null
}

/** Legacy `getMediaItemShareBySlug`: the share plus its share playback session (reused when the cookie names one for this share). */
export async function openMediaItemShare(deps: ShareDeps, slug: string, startTimeQuery: unknown, cookieSessionId: string | undefined, client: ClientInfo): Promise<OpenShareResult> {
  const out: OpenShareResult = { result: { ok: false, status: 404 }, clearCookie: false, setCookie: null }
  const { shares } = deps
  // Optional start time
  let startTime = typeof startTimeQuery === 'string' && startTimeQuery !== '' && !isNaN(startTimeQuery as unknown as number) ? Math.max(0, parseInt(startTimeQuery)) : 0

  const mediaItemShare = shares.findBySlug(slug)
  if (!mediaItemShare) {
    logger.warn(`[ShareController] Media item share not found with slug ${slug}`)
    return out
  }
  if (mediaItemShare.expiresAt && mediaItemShare.expiresAt.valueOf() < Date.now()) {
    await shares.remove(mediaItemShare.id)
    out.result = { ok: false, status: 404, message: 'Media item share not found' }
    return out
  }
  if (await shareHidden(deps.db, shares, mediaItemShare)) {
    logger.warn(`[ShareController] Media item share not found with slug ${slug}`)
    return out
  }

  if (cookieSessionId) {
    const playbackSession = shares.findPlaybackSessionBySessionId(cookieSessionId)
    if (playbackSession) {
      if (mediaItemShare.id === playbackSession.mediaItemShareId) {
        logger.debug(`[ShareController] Found share playback session ${cookieSessionId}`)
        // If ?t was provided, override the cached currentTime
        if (startTime > 0 && startTime < (playbackSession.duration as number)) playbackSession.currentTime = startTime
        out.result = { ok: true, value: { ...mediaItemShare, playbackSession: playbackSessionToJSONForClient(playbackSession) } }
        return out
      }
      // Changed media item share - close other session
      logger.debug(`[ShareController] Other playback session is already open for share session. Closing session "${playbackSession.displayTitle}"`)
      shares.closeSharePlaybackSession(playbackSession)
    } else {
      logger.info(`[ShareController] Share playback session not found with id ${cookieSessionId}`)
      if (!isUUIDv4(cookieSessionId)) {
        logger.warn(`[ShareController] Invalid share session id ${cookieSessionId}`)
        out.clearCookie = true
      }
    }
  }

  try {
    const found = await shareLibraryItem(deps, mediaItemShare.mediaItemId, mediaItemShare.mediaItemType)
    if (!found) {
      out.result = { ok: false, status: 404, message: 'Media item not found' }
      return out
    }
    const { item: libraryItem, coverAspectRatio } = found

    let startOffset = 0
    const publicTracks = bookIncludedAudioFiles(libraryItem.media).map((audioFile) => {
      const audioTrack = {
        index: audioFile.index,
        startOffset,
        duration: audioFile.duration,
        title: audioFile.metadata.filename || '',
        contentUrl: `${deps.routerBasePath}/public/share/${slug}/track/${audioFile.index}`,
        mimeType: audioFile.mimeType,
        codec: audioFile.codec || null,
        metadata: structuredClone(audioFile.metadata)
      }
      startOffset += audioTrack.duration
      return audioTrack
    })

    if (startTime > startOffset) {
      logger.warn(`[ShareController] Start time ${startTime} is greater than total duration ${startOffset}`)
      startTime = 0
    }

    // A non-v4 cookie is cleared above and still reused as the session id here, as in legacy.
    const shareSessionId = cookieSessionId || crypto.randomUUID()
    const deviceInfo = await getDeviceInfo(deps.db, client, { clientName: 'Abs Web Share', deviceId: shareSessionId }, null)

    const session: OpenPlaybackSession = newPlaybackSession(libraryItem, null, 'web-share', deviceInfo, startTime)
    session.audioTracks = publicTracks
    session.playMethod = PlayMethod.DIRECTPLAY
    session.shareSessionId = shareSessionId
    session.mediaItemShareId = mediaItemShare.id
    session.coverAspectRatio = coverAspectRatio

    const playbackSession = playbackSessionToJSONForClient(session)
    shares.addOpenSharePlaybackSession(session)

    out.setCookie = { value: shareSessionId, maxAgeMs: SHARE_COOKIE_MAX_AGE_MS }
    out.result = { ok: true, value: { ...mediaItemShare, playbackSession } }
    return out
  } catch (error) {
    logger.error(`[ShareController] Failed`, error)
    out.result = { ok: false, status: 500, message: 'Internal server error' }
    return out
  }
}

/**
 * The checks every cookie route makes after "Share session not set": the share by slug (404; also a share whose owner may no longer
 * open its item, P2-R51), `isDownloadable` for a download (403), then the open share session of this share (404).
 */
export async function findShareSession({ db, shares }: Pick<ShareDeps, 'db' | 'shares'>, slug: string, sessionId: string, { download = false } = {}): Promise<PortResult<{ share: MediaItemShareClientJSON; session: OpenPlaybackSession }>> {
  const share = shares.findBySlug(slug)
  if (!share || (await shareHidden(db, shares, share))) return { ok: false, status: 404 }
  if (download && !share.isDownloadable) return { ok: false, status: 403, message: 'Download is not allowed for this item' }
  const session = shares.findPlaybackSessionBySessionId(sessionId)
  if (!session || session.mediaItemShareId !== share.id) return { ok: false, status: 404, message: 'Share session not found' }
  return { ok: true, value: { share, session } }
}

/** Legacy `updateMediaItemShareProgress` after the cookie check (204). */
export async function updateShareProgress(deps: Pick<ShareDeps, 'db' | 'shares'>, slug: string, sessionId: string, currentTime: any): Promise<PortResult> {
  if (currentTime === null || typeof currentTime === 'object' || isNaN(currentTime) || currentTime < 0) return { ok: false, status: 400, message: 'Invalid current time' }
  const found = await findShareSession(deps, slug, sessionId)
  if (!found.ok) return found
  const { session } = found.value
  // Math.min coerces a numeric string, as in legacy.
  session.currentTime = Math.min(currentTime, session.duration as number)
  session.updatedAt = Date.now()
  logger.debug(`[ShareController] Update share playback session ${sessionId} currentTime: ${session.currentTime}`)
  return { ok: true, value: undefined }
}

/** Legacy `libraryItemModel.findByPk(id, { attributes: ['id', 'path', 'relPath', 'isFile'] })` for a share download. */
export async function shareDownloadItem(db: Db, libraryItemId: string | null) {
  if (!libraryItemId) return null
  const [row] = await db.select({ id: libraryItems.id, path: libraryItems.path, relPath: libraryItems.relPath, isFile: libraryItems.isFile }).from(libraryItems).where(eq(libraryItems.id, libraryItemId)).limit(1)
  return row ?? null
}
