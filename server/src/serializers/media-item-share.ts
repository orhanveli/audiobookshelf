import type { MediaItemShareRow } from '../db/schema'

// Legacy `models/MediaItemShare.js`.

/** Legacy `mediaItemShare.toJSON()`: every column in model attribute order; dates stay `Date`s. */
export type MediaItemShareJSON = Pick<MediaItemShareRow, 'id' | 'mediaItemId' | 'mediaItemType' | 'slug' | 'pash' | 'expiresAt' | 'extraData' | 'isDownloadable' | 'createdAt' | 'updatedAt' | 'userId'>

/** What `ShareManager` keeps for each open share (`ShareManager.js:104, 128, 140`). */
export function mediaItemShareToJSON(row: MediaItemShareRow): MediaItemShareJSON {
  return {
    id: row.id,
    mediaItemId: row.mediaItemId,
    mediaItemType: row.mediaItemType,
    slug: row.slug,
    pash: row.pash,
    expiresAt: row.expiresAt,
    extraData: row.extraData,
    isDownloadable: row.isDownloadable,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    userId: row.userId
  }
}

/** Legacy `MediaItemShare.toJSONForClient()` (the `share_open` payload). */
export function mediaItemShareToJSONForClient(row: MediaItemShareRow) {
  return {
    id: row.id,
    mediaItemId: row.mediaItemId,
    mediaItemType: row.mediaItemType,
    slug: row.slug,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isDownloadable: row.isDownloadable
  }
}

/**
 * What `ShareManager` sends (`share_closed`) and returns from `findBy*`: the stored `toJSON()` object without `pash`, `userId` and
 * `extraData`, keeping its key order (so not the same order as `toJSONForClient`).
 */
export function mediaItemShareJSONForClient(share: MediaItemShareJSON) {
  const { pash: _pash, userId: _userId, extraData: _extraData, ...forClient } = share
  return forClient
}
