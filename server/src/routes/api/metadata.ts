import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { getQueryParamAsString, NotFoundError, ValidationError } from '../../http/metadata-query'
import { qsQuery } from '../../http/query'
import { logger } from '../../lib/logger'
import { messageOf } from '../../services/metadata/http'
import { isValidASIN } from '../../services/metadata/text'

/** Legacy `SearchController`'s catch: logs `[SearchController] <method>: <message>`, answers a known error with its status, else 500. */
function searchError(c: Parameters<typeof json>[0], method: string, error: unknown, known: (error: unknown) => error is ValidationError | NotFoundError) {
  logger.error(`[SearchController] ${method}: ${messageOf(error)}`)
  if (known(error)) return json(c, { error: error.message }, error.status as ContentfulStatusCode)
  return json(c, { error: 'Internal server error' }, 500)
}
const isValidation = (error: unknown): error is ValidationError => error instanceof ValidationError
const isValidationOrNotFound = (error: unknown): error is ValidationError | NotFoundError => error instanceof ValidationError || error instanceof NotFoundError

/**
 * A7 metadata: `/search`, `/custom-metadata-providers`, match. Pre-mounted in `routes/api/index.ts` (S4).
 * Ported from legacy `SearchController` (ApiRouter.js:291-295). No permission checks: any signed-in user, as in legacy.
 */
export function metadataRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .get('/search/covers', async (c) => {
      try {
        const query = qsQuery(c)
        const podcast = query.podcast === '1' || query.podcast === 1
        const title = getQueryParamAsString(query, 'title', '', true)
        const author = getQueryParamAsString(query, 'author', '')
        const provider = getQueryParamAsString(query, 'provider', 'google')

        const { bookFinder, podcastFinder } = deps.areas.metadata
        const results = podcast ? await podcastFinder.findCovers(title) : await bookFinder.findCovers(provider, title, author)
        return json(c, { results })
      } catch (error) {
        return searchError(c, 'findCovers', error, isValidation)
      }
    })
    .get('/search/books', async (c) => {
      try {
        const query = qsQuery(c)
        const provider = getQueryParamAsString(query, 'provider', 'google')
        const title = getQueryParamAsString(query, 'title', '')
        const author = getQueryParamAsString(query, 'author', '')
        const id = getQueryParamAsString(query, 'id', undefined)

        // Legacy looks the item up without checking the user's access to it (SearchController.fetchLibraryItem)
        const libraryItem = id ? await deps.libraryItems.getExpandedById(id) : null
        if (id && !libraryItem) throw new NotFoundError(`library item "${id}" not found`)

        return json(c, await deps.areas.metadata.bookFinder.search(libraryItem, provider, title, author))
      } catch (error) {
        return searchError(c, 'findBooks', error, isValidationOrNotFound)
      }
    })
    .get('/search/podcast', async (c) => {
      try {
        const query = qsQuery(c)
        const term = getQueryParamAsString(query, 'term', '', true)
        const country = getQueryParamAsString(query, 'country', 'us')
        return json(c, await deps.areas.metadata.podcastFinder.search(term, { country }))
      } catch (error) {
        return searchError(c, 'findPodcasts', error, isValidation)
      }
    })
    .get('/search/authors', async (c) => {
      try {
        const query = getQueryParamAsString(qsQuery(c), 'q', '', true)
        return json(c, await deps.areas.metadata.authorFinder.findAuthorByName(query))
      } catch (error) {
        return searchError(c, 'findAuthor', error, isValidation)
      }
    })
    .get('/search/chapters', async (c) => {
      try {
        const query = qsQuery(c)
        const asin = getQueryParamAsString(query, 'asin', '', true)
        const region = getQueryParamAsString(query, 'region', 'us').toLowerCase()
        if (!isValidASIN(asin.toUpperCase())) throw new ValidationError('asin', 'is invalid')

        const chapterData = await deps.areas.metadata.bookFinder.findChapters(asin, region)
        if (!chapterData) return json(c, { error: 'Chapters not found', stringKey: 'MessageChaptersNotFound' })
        return json(c, chapterData)
      } catch (error) {
        logger.error(`[SearchController] findChapters: ${messageOf(error)}`)
        if (error instanceof ValidationError) {
          if (error.paramName === 'asin') return json(c, { error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' })
          if (error.paramName === 'region') return json(c, { error: 'Invalid region', stringKey: 'MessageInvalidRegion' })
        }
        return json(c, { error: 'Internal server error' }, 500)
      }
    })
}
