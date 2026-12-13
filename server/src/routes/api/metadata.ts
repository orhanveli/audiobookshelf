import { Hono, type MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AppEnv } from '../../app'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import type { AppDeps } from '../../deps'
import { json } from '../../http/json'
import { getQueryParamAsString, NotFoundError, ValidationError } from '../../http/metadata-query'
import { qsQuery } from '../../http/query'
import { sendStatus } from '../../http/send-status'
import { logger } from '../../lib/logger'
import { messageOf } from '../../services/metadata/http'
import { isValidASIN } from '../../services/metadata/text'
import { customMetadataProviderToClientJson, customMetadataProviderToJSON, type ProviderValue } from '../../serializers/custom-metadata-provider'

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

/** Legacy `utils.validateUrl` (`utils/index.js:233-241`), as a test. */
function validUrl(rawUrl: unknown): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    new URL(rawUrl)
    return true
  } catch (error) {
    logger.error(`Invalid URL "${rawUrl}"`, error)
    return false
  }
}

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

  return new Hono<AppEnv>()
    .get('/search/providers', async (c) => json(c, { providers: await deps.areas.metadata.customProviders.getAllProviders() }))
    .get('/custom-metadata-providers', providersMiddleware, async (c) => {
      const providers = await deps.areas.metadata.customProviders.findAll()
      return json(c, { providers: providers.map(customMetadataProviderToJSON) })
    })
    .post('/custom-metadata-providers', providersMiddleware, async (c) => {
      const { name, url, mediaType, authHeaderValue } = c.get('body')
      if (!name || !url || !mediaType) return sendText(c, 'Invalid request body', 400)

      // Legacy `utils.validateUrl`; the row keeps the URL as sent, not the parsed one.
      if (!validUrl(url)) {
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
      return json(c, { provider: created })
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
}
