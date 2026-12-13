import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { logger } from '../../lib/logger'
import type { Plan3Ports } from '../../ports'
import { bookHasAudioTracks } from '../../serializers/book'
import type { AuthedUser } from '../tokens'
import { isPodcastMedia, type LibraryItemExpanded, type LibraryItemService } from '../library-items'

/** Legacy `isMissing || !hasAudioTracks || !isBook` (`ToolsController`): a book with included audio files. */
export const canEmbed = (item: LibraryItemExpanded): boolean => !item.isMissing && !isPodcastMedia(item.media) && bookHasAudioTracks(item.media)

/** The batch's items, or the answer that stops it (`message` absent: `sendStatus`), or `null` where legacy's handler throws. */
export type BatchItems = { items: LibraryItemExpanded[] } | { status: 400 | 403 | 404; message?: string } | null

/** Legacy `ToolsController` checks that do not need the request (the work itself is Plan 3's `MediaToolsPort`). */
export class ToolsService {
  constructor(private readonly deps: { libraryItems: LibraryItemService; ports: Plan3Ports }) {}

  /**
   * Legacy `ToolsController.batchEmbedMetadata`'s checks, item by item in body order: found (404), user access (403), a book
   * with audio (400), not already queued (400). `null` (a 500 here; legacy's process exits, porting/admin.md P2-R26) where
   * legacy throws: a list that is not iterable, or an id `findByPk` refuses (not a string or number).
   */
  async batchItems(user: AuthedUser, libraryItemIds: unknown): Promise<BatchItems> {
    const ids = (libraryItemIds || []) as { length?: unknown }
    if (!ids.length) return { status: 400, message: 'Invalid request payload' }
    // `for...of` over a string walks its characters, as in legacy.
    if (typeof ids !== 'string' && !Array.isArray(ids)) return null
    const items: LibraryItemExpanded[] = []
    for (const libraryItemId of ids as unknown[]) {
      if (libraryItemId && typeof libraryItemId !== 'string' && typeof libraryItemId !== 'number') return null
      const libraryItem = libraryItemId ? await this.deps.libraryItems.getExpandedById(String(libraryItemId)) : null
      if (!libraryItem) {
        logger.error(`[ToolsController] Batch embed metadata library item (${libraryItemId}) not found`)
        return { status: 404 }
      }
      if (!checkCanAccessLibraryItem(user, libraryItem)) {
        logger.error(`[ToolsController] Batch embed metadata library item (${libraryItemId}) not accessible to user "${user.username}"`)
        return { status: 403 }
      }
      if (!canEmbed(libraryItem)) {
        logger.error(`[ToolsController] Batch embed invalid library item (${libraryItemId})`)
        return { status: 400 }
      }
      if (this.deps.ports.mediaTools.isEmbedding(libraryItem.id)) {
        logger.error(`[ToolsController] Batch embed library item (${libraryItemId}) is already in queue or processing`)
        return { status: 400, message: 'Library item is already in queue or processing' }
      }
      items.push(libraryItem)
    }
    return { items }
  }
}
