import { isPodcastMedia, type LibraryItemExpanded } from '../services/library-items'
import { bookToOldJSON, bookToOldJSONExpanded, bookToOldJSONMinified } from './book'
import { libraryFileToJSON } from './files'
import { podcastToOldJSON, podcastToOldJSONExpanded, podcastToOldJSONMinified } from './podcast'

// Legacy `models/LibraryItem.js`. Key order is part of the contract with clients and the parity suite.

function requireMedia(item: LibraryItemExpanded) {
  if (!item.media) throw new Error(`[LibraryItem] Cannot convert to old JSON without media for library item "${item.id}"`)
}

/** Legacy `getLibraryFilesJson`: `fileType` is not saved in the column, so it is added on output. */
const libraryFilesJson = (item: LibraryItemExpanded) => (item.libraryFiles ?? []).map(libraryFileToJSON)

/** Legacy `LibraryItem.toOldJSON`. */
export function libraryItemToOldJSON(item: LibraryItemExpanded) {
  requireMedia(item)
  return {
    id: item.id,
    ino: item.ino,
    oldLibraryItemId: item.extraData?.oldLibraryItemId || null,
    libraryId: item.libraryId,
    folderId: item.libraryFolderId,
    path: item.path,
    relPath: item.relPath,
    isFile: item.isFile,
    mtimeMs: item.mtime?.valueOf(),
    ctimeMs: item.ctime?.valueOf(),
    birthtimeMs: item.birthtime?.valueOf(),
    addedAt: item.createdAt.valueOf(),
    updatedAt: item.updatedAt.valueOf(),
    lastScan: item.lastScan?.valueOf(),
    scanVersion: item.lastScanVersion,
    isMissing: !!item.isMissing,
    isInvalid: !!item.isInvalid,
    mediaType: item.mediaType,
    media: isPodcastMedia(item.media) ? podcastToOldJSON(item.media, item.id) : bookToOldJSON(item.media, item.id),
    libraryFiles: libraryFilesJson(item)
  }
}

/** Legacy `LibraryItem.toOldJSONMinified`: list and shelf endpoints. */
export function libraryItemToOldJSONMinified(item: LibraryItemExpanded) {
  requireMedia(item)
  return {
    id: item.id,
    ino: item.ino,
    oldLibraryItemId: item.extraData?.oldLibraryItemId || null,
    libraryId: item.libraryId,
    folderId: item.libraryFolderId,
    path: item.path,
    relPath: item.relPath,
    isFile: item.isFile,
    mtimeMs: item.mtime?.valueOf(),
    ctimeMs: item.ctime?.valueOf(),
    birthtimeMs: item.birthtime?.valueOf(),
    addedAt: item.createdAt.valueOf(),
    updatedAt: item.updatedAt.valueOf(),
    isMissing: !!item.isMissing,
    isInvalid: !!item.isInvalid,
    mediaType: item.mediaType,
    media: isPodcastMedia(item.media) ? podcastToOldJSONMinified(item.media) : bookToOldJSONMinified(item.media),
    numFiles: (item.libraryFiles ?? []).length,
    size: item.size
  }
}

/** Legacy `LibraryItem.toOldJSONExpanded`: item detail and socket events; the minified JSON, then the expanded-only keys. */
export function libraryItemToOldJSONExpanded(item: LibraryItemExpanded) {
  return {
    ...libraryItemToOldJSONMinified(item),
    lastScan: item.lastScan?.valueOf(),
    scanVersion: item.lastScanVersion,
    media: isPodcastMedia(item.media) ? podcastToOldJSONExpanded(item.media, item.id) : bookToOldJSONExpanded(item.media, item.id),
    libraryFiles: libraryFilesJson(item)
  }
}
