import { eq } from 'drizzle-orm'
import type { Db } from '../db'
import { mediaItemShares, type MediaItemShareRow } from '../db/schema'
import { elapsedPretty } from '../lib/elapsed-pretty'
import { LongTimeout } from '../lib/long-timeout'
import { logger } from '../lib/logger'
import type { OpenPlaybackSession, Plan3Ports } from '../ports'
import { mediaItemShareJSONForClient, mediaItemShareToJSON, mediaItemShareToJSONCreated, mediaItemShareToJSONForClient, type MediaItemShareClientJSON, type MediaItemShareCreatedJSON, type MediaItemShareJSON, type NewMediaItemShare } from '../serializers/media-item-share'

/** Legacy `OpenMediaItemShareObject`. */
export interface OpenMediaItemShare {
  id: string
  /** A share loaded at `init()` holds the full row (`toJSON()` of a loaded instance); one `add()`ed holds the creation-shaped object. */
  mediaItemShare: MediaItemShareJSON | MediaItemShareCreatedJSON
  timeout?: LongTimeout
}

const STALE_SESSION_MS = 1000 * 60 * 60 * 24

/**
 * Legacy `managers/ShareManager.js`: the open media item shares (kept in memory, expiry timers included) and the open share
 * playback sessions (never saved). A share is deleted when it expires, so an expired share is never findable by slug.
 */
export class ShareRegistry {
  private readonly db: Db
  private readonly ports: Pick<Plan3Ports, 'realtime'>
  private openShares: OpenMediaItemShare[] = []
  /** Share sessions A4.3 opens; legacy `ShareManager.openSharePlaybackSessions`. */
  openSharePlaybackSessions: OpenPlaybackSession[] = []

  constructor({ db, ports }: { db: Db; ports: Pick<Plan3Ports, 'realtime'> }) {
    this.db = db
    this.ports = ports
  }

  /** Legacy `loadMediaItemShares`: remove the expired shares, schedule the rest. */
  async init(): Promise<void> {
    for (const share of await this.db.select().from(mediaItemShares)) {
      if (share.expiresAt && share.expiresAt.valueOf() < Date.now()) {
        logger.info(`[ShareManager] Removing expired media item share "${share.id}"`)
        await this.destroy(share.id)
      } else if (share.expiresAt) {
        this.schedule(share)
      } else {
        logger.info(`[ShareManager] Loaded permanent media item share "${share.id}"`)
        this.openShares.push({ id: share.id, mediaItemShare: mediaItemShareToJSON(share) })
      }
    }
  }

  /** Legacy `findByMediaItemId`: a copy of the stored object without `pash`, `userId` and `extraData` (client-safe; changing it leaves the registry alone). */
  findByMediaItemId(mediaItemId: string): MediaItemShareClientJSON | null {
    const open = this.openShares.find((s) => s.mediaItemShare.mediaItemId === mediaItemId)
    return open ? mediaItemShareJSONForClient(open.mediaItemShare) : null
  }

  /** Legacy `findBySlug` (same copy as `findByMediaItemId`). */
  findBySlug(slug: string): MediaItemShareClientJSON | null {
    const open = this.openShares.find((s) => s.mediaItemShare.slug === slug)
    return open ? mediaItemShareJSONForClient(open.mediaItemShare) : null
  }

  /** The stored `userId` of an open share (the admin who created it; P2-R51 re-checks their access). */
  ownerIdOf(shareId: string): string | null {
    return this.openShares.find((s) => s.id === shareId)?.mediaItemShare.userId ?? null
  }

  /** Legacy `openMediaItemShare`: track a newly created share (stored as legacy stores the instance `create()` returned) and tell the admins. */
  add(share: NewMediaItemShare): void {
    if (share.expiresAt) this.schedule(share, mediaItemShareToJSONCreated(share))
    else this.openShares.push({ id: share.id, mediaItemShare: mediaItemShareToJSONCreated(share) })
    this.ports.realtime.adminEmitter('share_open', mediaItemShareToJSONForClient(share))
  }

  /** Legacy `removeMediaItemShare`: stop tracking the share and its sessions, delete the row, tell the admins. */
  async remove(shareId: string): Promise<void> {
    const open = this.openShares.find((s) => s.id === shareId)
    if (!open) return
    open.timeout?.clear()
    this.openShares = this.openShares.filter((s) => s.id !== shareId)
    this.openSharePlaybackSessions = this.openSharePlaybackSessions.filter((s) => s.mediaItemShareId !== shareId)
    await this.destroy(shareId)
    this.ports.realtime.adminEmitter('share_closed', mediaItemShareJSONForClient(open.mediaItemShare))
  }

  /** Legacy `addOpenSharePlaybackSession`. */
  addOpenSharePlaybackSession(session: OpenPlaybackSession): void {
    logger.info(`[ShareManager] Adding new open share playback session "${session.displayTitle}"`)
    this.openSharePlaybackSessions.push(session)
  }

  /** Legacy `closeSharePlaybackSession`. */
  closeSharePlaybackSession(session: OpenPlaybackSession): void {
    logger.info(`[ShareManager] Closing share playback session "${session.displayTitle}"`)
    this.openSharePlaybackSessions = this.openSharePlaybackSessions.filter((s) => s.id !== session.id)
  }

  /** Legacy `findPlaybackSessionBySessionId`: the open share session whose `share_session_id` cookie is `shareSessionId`. */
  findPlaybackSessionBySessionId(shareSessionId: string): OpenPlaybackSession | undefined {
    return this.openSharePlaybackSessions.find((s) => s.shareSessionId === shareSessionId)
  }

  /** Legacy `closeStaleOpenShareSessions`: drop open share sessions not updated in the last 24 hours. */
  closeStaleOpenShareSessions(): void {
    const cutoff = Date.now() - STALE_SESSION_MS
    for (const session of this.openSharePlaybackSessions.filter((s) => s.updatedAt < cutoff)) {
      logger.info(`[PlaybackSessionManager] Closing stale session "${session.displayTitle}" (${session.id}) last updated at ${new Date(session.updatedAt)}`)
      this.closeSharePlaybackSession(session)
    }
  }

  /** Cancel every pending expiry timer (shutdown, tests). The shares stay open and in the DB. */
  close(): void {
    for (const share of this.openShares) share.timeout?.clear()
  }

  /**
   * Restore reset: clears every pending expiry timer, empties the open share list, then `init()` from the DB, so each share is
   * held once (a bare `init()` would list every permanent share twice). `openSharePlaybackSessions` is kept (open sessions are
   * kept, as legacy). No legacy equivalent (legacy's `ShareManager` kept its list until restart).
   */
  async reload(): Promise<void> {
    this.close()
    this.openShares = []
    await this.init()
  }

  /** Legacy `scheduleMediaItemShare`. */
  private schedule(share: NewMediaItemShare, json: MediaItemShareJSON | MediaItemShareCreatedJSON = mediaItemShareToJSON(share as MediaItemShareRow)): void {
    if (!share.expiresAt) return
    const duration = share.expiresAt.valueOf() - Date.now()
    if (duration <= 0) {
      logger.warn(`[ShareManager] Attempted to schedule expired media item share "${share.id}"`)
      this.destroy(share.id).catch((error) => logger.error(`[ShareManager] Failed to remove expired media item share "${share.id}"`, error))
      return
    }
    const timeout = new LongTimeout(duration, () => {
      logger.info(`[ShareManager] Removing expired media item share "${share.id}"`)
      this.remove(share.id).catch((error) => logger.error(`[ShareManager] Failed to remove expired media item share "${share.id}"`, error))
    })
    this.openShares.push({ id: share.id, mediaItemShare: json, timeout })
    logger.info(`[ShareManager] Scheduled media item share "${share.id}" to expire in ${elapsedPretty(duration / 1000)}`)
  }

  private async destroy(shareId: string): Promise<void> {
    await this.db.delete(mediaItemShares).where(eq(mediaItemShares.id, shareId))
  }
}
