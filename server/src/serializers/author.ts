import type { AuthorRow } from '../db/schema'
import { sanitize } from '../lib/sanitize'

/** Legacy `Author.toOldJSON`. Key order is part of the contract with clients and the parity suite. */
export function authorToOldJSON(author: AuthorRow) {
  return {
    id: author.id,
    asin: author.asin,
    name: author.name,
    description: author.description ? sanitize(author.description) || null : author.description,
    imagePath: author.imagePath,
    libraryId: author.libraryId,
    addedAt: author.createdAt.valueOf(),
    updatedAt: author.updatedAt.valueOf()
  }
}

/** Legacy `Author.toOldJSONExpanded(numBooks)`. */
export function authorToOldJSONExpanded(author: AuthorRow, numBooks = 0) {
  return { ...authorToOldJSON(author), numBooks }
}
