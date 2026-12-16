import type { MediaItemShareRow } from '../db/schema'

// Legacy `models/MediaItemShare.js`.

/** Legacy `mediaItemShare.toJSON()`: every column in model attribute order; dates stay `Date`s. */
export type MediaItemShareJSON = Pick<MediaItemShareRow, 'id' | 'mediaItemId' | 'mediaItemType' | 'slug' | 'pash' | 'expiresAt' | 'extraData' | 'isDownloadable' | 'createdAt' | 'updatedAt' | 'userId'>

/**
 * A share as the create route has it: `isDownloadable` stays unset (`undefined`) when the request body omitted it, as in legacy, and
 * is whatever Sequelize's BOOLEAN sanitizer left (`'0'`, `'yes'`, `2`, ... stay as sent; only 'true'/'false' and 1/0 become booleans).
 */
export type NewMediaItemShare = Omit<MediaItemShareRow, 'isDownloadable'> & { isDownloadable?: unknown }

/**
 * What legacy `ShareManager` keeps for a share created at runtime: the instance `create()` returned, `toJSON()` of which holds only
 * the keys the create route set, in that order (no `pash`, no `extraData`). `isDownloadable` is absent when the request omitted it.
 */
export type MediaItemShareCreatedJSON = Pick<MediaItemShareRow, 'id' | 'slug' | 'expiresAt' | 'mediaItemId' | 'mediaItemType' | 'userId' | 'updatedAt' | 'createdAt'> & { isDownloadable?: unknown }

/** `ShareController.js:360-369` then `ShareManager.openMediaItemShare`: the stored JSON of a created share. */
export function mediaItemShareToJSONCreated(row: NewMediaItemShare): MediaItemShareCreatedJSON {
  return {
    id: row.id,
    slug: row.slug,
    expiresAt: row.expiresAt,
    mediaItemId: row.mediaItemId,
    mediaItemType: row.mediaItemType,
    userId: row.userId,
    ...(row.isDownloadable === undefined ? {} : { isDownloadable: row.isDownloadable }),
    updatedAt: row.updatedAt,
    createdAt: row.createdAt
  }
}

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
export function mediaItemShareToJSONForClient(row: NewMediaItemShare) {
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
export type MediaItemShareClientJSON = Omit<MediaItemShareCreatedJSON, 'userId'>

export function mediaItemShareJSONForClient(share: MediaItemShareJSON | MediaItemShareCreatedJSON): MediaItemShareClientJSON {
  const { pash: _pash, userId: _userId, extraData: _extraData, ...forClient } = share as MediaItemShareJSON
  return forClient
}
