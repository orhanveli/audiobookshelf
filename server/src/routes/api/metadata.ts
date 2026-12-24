import { count, eq } from 'drizzle-orm'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { usersOfLibrary } from '../../auth/library-access'
import { authors, bookAuthors } from '../../db/schema'
import { requireAuthor } from '../../http/author'
import { requireLibraryItem } from '../../http/library-item'
import { errorPage } from '../../http/not-found'
import { requireLibraryAccess } from '../../http/permissions'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { getQueryParamAsString, NotFoundError, ValidationError } from '../../http/metadata-query'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { validateUrl } from '../../lib/validate-url'
import { messageOf } from '../../services/metadata/http'
import { MatchCrash, type QuickMatchOptions } from '../../services/metadata/quick-match'
import { isValidASIN } from '../../services/metadata/text'
import { sanitize } from '../../lib/sanitize'
import { authorToOldJSON, authorToOldJSONExpanded } from '../../serializers/author'
import { createdCustomMetadataProviderToJSON, customMetadataProviderToClientJson, customMetadataProviderToJSON, type ProviderValue } from '../../serializers/custom-metadata-provider'

/** Legacy `SearchController`'s catch: logs `[SearchController] <method>: <message>`, answers a known error with its status, else 500. */
function searchError(c: Parameters<typeof json>[0], method: string, error: unknown, known: (error: unknown) => error is ValidationError | NotFoundError) {
  logger.error(`[SearchController] ${method}: ${messageOf(error)}`)
  if (known(error)) return json(c, { error: error.message }, error.status as ContentfulStatusCode)
  return json(c, { error: 'Internal server error' }, 500)
}
const isValidation = (error: unknown): error is ValidationError => error instanceof ValidationError
const isValidationOrNotFound = (error: unknown): error is ValidationError | NotFoundError => error instanceof ValidationError || error instanceof NotFoundError

// Express `res.status(400).send(text)`.
const sendText = (c: Parameters<typeof json>[0], text: string, status: ContentfulStatusCode) => c.body(text, status, { 'content-type': 'text/html; charset=utf-8' })

/**
 * A7 metadata: `/search`, `/custom-metadata-providers`, match. Pre-mounted in `routes/api/index.ts` (S4).
 * Ported from legacy `SearchController` (ApiRouter.js:291-295). Any signed-in user, as in legacy; `/search/books?id=` checks access to the item (P2-R44).
 */
export function metadataRoutes(deps: AppDeps): Hono<AppEnv> {
  /** `CustomMetadataProviderController.middleware`: admin or up (the `:id` lookup is in the DELETE handler, the only route with one). */
  const providersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
    const user = c.get('user')!
    if (user.type !== 'root' && user.type !== 'admin') {
      // Legacy's `req.path` is the path below the `/api` mount.
      logger.warn(`[CustomMetadataProviderController] Non-admin user "${user.username}" attempted access route "${c.req.path.slice(`${deps.config.routerBasePath}/api`.length)}"`)
      return sendStatus(c, 403)
    }
    await next()
  }

  /** A legacy throw inside an async handler exits its process (`Server.js:248-251`); here it is the 500 page and a log line (P2-R26). */
  const crashed = (c: Parameters<typeof json>[0], where: string, error: unknown) => {
    if (!(error instanceof MatchCrash)) throw error
    logger.error(`${where}: ${error.message}`)
    return errorPage(c, 500, 'Internal Server Error')
  }

  return (
    new Hono<AppEnv>()
      // LibraryController.matchAll (ApiRouter.js:91): answers at once, the match runs on
      .get('/libraries/:id/matchall', requireLibraryAccess, (c) => {
        const user = c.get('user')!
        if (user.type !== 'root' && user.type !== 'admin') {
          logger.error(`[LibraryController] Non-root user "${user.username}" attempted to match library items`)
          return sendStatus(c, 403)
        }
        deps.areas.metadata.matchLibraryItems(deps.areas.items, c.get('library')!).catch((error) => logger.error(`[Scanner] matchLibraryItems: ${messageOf(error)}`))
        return sendStatus(c, 200)
      })
      // LibraryItemController.batchQuickMatch (ApiRouter.js:106): answers 200, then matches each item and tells the user
      .post('/items/batch/quickmatch', async (c) => {
        const user = c.get('user')!
        if (user.type !== 'root' && user.type !== 'admin') {
          logger.warn(`Non-admin user "${user.username}" other than admin attempted to batch quick match library items`)
          return sendStatus(c, 403)
        }
        const body = c.get('body')
        const ids = body.libraryItemIds as unknown
        if (!(ids as { length?: unknown } | null | undefined)?.length) return sendStatus(c, 400)
        // Sequelize's `where: { id }` takes a string or a list of them; an object (or a list holding one) throws in legacy, which exits (P2-R26)
        const idList = typeof ids === 'string' ? [ids] : Array.isArray(ids) && ids.every((id) => typeof id === 'string' || typeof id === 'number') ? ids.map(String) : null
        if (!idList) return sendStatus(c, 400)
        const libraryItems = await deps.libraryItems.findAllExpandedWhere({ ids: idList })
        if (!libraryItems.length) return sendStatus(c, 400)
        if (libraryItems.some((item) => !checkCanAccessLibraryItem(user, item))) return sendStatus(c, 403)

        const reqBodyOptions = (body.options || {}) as Record<string, unknown>
        const options: QuickMatchOptions = {}
        if (reqBodyOptions.provider && typeof reqBodyOptions.provider === 'string') options.provider = reqBodyOptions.provider
        if (reqBodyOptions.overrideCover !== undefined) options.overrideCover = !!reqBodyOptions.overrideCover
        if (reqBodyOptions.overrideDetails !== undefined) options.overrideDetails = !!reqBodyOptions.overrideDetails

        const run = async () => {
          let itemsUpdated = 0
          let itemsUnmatched = 0
          for (const libraryItem of libraryItems) {
            const matchResult = await deps.areas.metadata.quickMatchLibraryItem(deps.areas.items, libraryItem, options)
            if ('updated' in matchResult && matchResult.updated) itemsUpdated++
            else if ('warning' in matchResult) itemsUnmatched++
          }
          deps.ports.realtime.clientEmitter(user.id, 'batch_quickmatch_complete', { success: itemsUpdated > 0, updates: itemsUpdated, unmatched: itemsUnmatched })
        }
        // Legacy matches after answering; an error there exits its process (P2-R26): logged here
        deps.areas.metadata.whileMatching(run).catch((error) => logger.error(`[LibraryItemController] batchQuickMatch: ${messageOf(error)}`))
        return sendStatus(c, 200)
      })
      // LibraryItemController.match (ApiRouter.js:117)
      .post('/items/:id/match', requireLibraryItem, async (c) => {
        const reqBody = c.get('body')
        const options: Record<string, unknown> = {}
        for (const key of ['provider', 'title', 'author', 'isbn', 'asin']) {
          if (reqBody[key] && typeof reqBody[key] === 'string') options[key] = reqBody[key]
        }
        if (reqBody.overrideCover !== undefined) options.overrideCover = !!reqBody.overrideCover
        if (reqBody.overrideDetails !== undefined) options.overrideDetails = !!reqBody.overrideDetails
        try {
          return json(c, await deps.areas.metadata.quickMatchLibraryItem(deps.areas.items, c.get('libraryItem')!, options as QuickMatchOptions))
        } catch (error) {
          return crashed(c, '[LibraryItemController] match', error)
        }
      })
      // AuthorController.match (ApiRouter.js:221)
      .post('/authors/:id/match', requireAuthor, (c) =>
        deps.areas.metadata.whileMatching(async () => {
          const body = c.get('body')
          const author = c.get('author')!
          const { authorFinder } = deps.areas.metadata
          const region = (body.region || 'us') as string
          const asin = body.asin as { toUpperCase?: () => string } | undefined
          const authorData = asin && isValidASIN(asin.toUpperCase?.() as string) ? await authorFinder.findAuthorByASIN(body.asin as string, region) : await authorFinder.findAuthorByName(body.q as string, region)
          if (!authorData) return sendText(c, 'Author not found', 404)
          logger.debug(`[AuthorController] match author with "${body.q || body.asin}"`, authorData)

          const changes: Record<string, unknown> = {}
          let hasUpdates = false
          if (authorData.asin && author.asin !== authorData.asin) {
            author.asin = changes.asin = authorData.asin
            hasUpdates = true
          }

          // Only updates image if there was no image before or the author ASIN was updated
          if (authorData.image && (!author.imagePath || hasUpdates)) {
            await deps.areas.items.purgeImageCache(author.id)
            const imageData = await deps.areas.items.saveAuthorImage(author, authorData.image)
            if ('path' in imageData && imageData.path) {
              if (author.imagePath !== imageData.path) changes.imagePath = imageData.path
              author.imagePath = imageData.path
              hasUpdates = true
            }
          }

          if (authorData.description) {
            // `sanitizeAuthorDescription` (AuthorController.js:24)
            const sanitized = sanitize(authorData.description)
            if (sanitized !== authorData.description) logger.debug(`[AuthorController] Sanitized description from "${authorData.description}" to "${sanitized}"`)
            const description = sanitized || null
            if (author.description !== description) {
              author.description = changes.description = description
              hasUpdates = true
            }
          }

          if (hasUpdates) {
            // `author.save()`: only the changed columns, with `updatedAt`, and nothing when nothing changed
            if (Object.keys(changes).length) {
              author.updatedAt = new Date()
              await deps.db
                .update(authors)
                .set({ ...changes, updatedAt: author.updatedAt })
                .where(eq(authors.id, author.id))
            }
            const numBooks = (await deps.db.select({ n: count() }).from(bookAuthors).where(eq(bookAuthors.authorId, author.id)))[0]!.n
            deps.ports.realtime.emitter('author_updated', authorToOldJSONExpanded(author, numBooks), usersOfLibrary(author.libraryId))
          }
          return json(c, { updated: hasUpdates, author: authorToOldJSON(author) })
        })
      )
      .get('/search/providers', async (c) => json(c, { providers: await deps.areas.metadata.customProviders.getAllProviders() }))
      .get('/custom-metadata-providers', providersMiddleware, async (c) => {
        const providers = await deps.areas.metadata.customProviders.findAll()
        return json(c, { providers: providers.map(customMetadataProviderToJSON) })
      })
      .post('/custom-metadata-providers', providersMiddleware, async (c) => {
        const { name, url, mediaType, authHeaderValue } = c.get('body')
        if (!name || !url || !mediaType) return sendText(c, 'Invalid request body', 400)

        // Legacy `utils.validateUrl`; the row keeps the URL as sent, not the parsed one.
        if (typeof url !== 'string' || !validateUrl(url)) {
          logger.error(`[CustomMetadataProviderController] Invalid url "${url}"`)
          return sendText(c, 'Invalid url', 400)
        }
        // An object or array makes Sequelize's create throw and legacy's unhandledRejection handler exit the process (Server.js:248-251); refused here (porting/metadata.md).
        const stored = (v: unknown): v is ProviderValue => v === null || ['string', 'number', 'boolean'].includes(typeof v)
        const auth = !authHeaderValue ? null : authHeaderValue
        if (!stored(name) || !stored(mediaType) || !stored(auth)) return sendText(c, 'Invalid request body', 400)

        const created = await deps.areas.metadata.customProviders.create({ name, mediaType, url, authHeaderValue: auth })
        // Legacy emits to every client (its TODO asks whether it should).
        deps.ports.realtime.emitter('custom_metadata_provider_added', customMetadataProviderToClientJson(created))
        return json(c, { provider: createdCustomMetadataProviderToJSON(created) })
      })
      .delete('/custom-metadata-providers/:id', providersMiddleware, async (c) => {
        const row = await deps.areas.metadata.customProviders.findById(c.req.param('id'))
        if (!row) return sendStatus(c, 404)
        const clientJson = customMetadataProviderToClientJson(row)
        await deps.areas.metadata.customProviders.remove(row)
        deps.ports.realtime.emitter('custom_metadata_provider_removed', clientJson)
        return sendStatus(c, 200)
      })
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

          // Legacy looks the item up without checking the user's access to it (SearchController.fetchLibraryItem), which reveals that
          // the id exists and, through an Audible matchConfidence, its duration: an item the user may not open is missing here (P2-R44).
          const found = id ? await deps.libraryItems.getExpandedById(id) : null
          const libraryItem = found && checkCanAccessLibraryItem(c.get('user')!, found) ? found : null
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
  )
}
