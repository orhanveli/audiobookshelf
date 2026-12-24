import pThrottle from 'p-throttle'
import { logger } from '../../../lib/logger'
import { HttpError, httpGet, messageOf, type Fetch, type Raw } from '../http'
import { isValidASIN, levenshteinDistance } from '../text'

export interface AuthorSearchObj {
  asin: string
  description: string
  image: string | null
  name: string
}

/**
 * Legacy `providers/Audnexus.js`. Legacy makes it a singleton so every caller shares one throttle; here the metadata area
 * builds one instance and hands it to every finder.
 */
export class Audnexus {
  readonly baseUrl = 'https://api.audnex.us'
  // Rate limit is 100 requests per minute (laxamentumtech/audnexus#-deployment-). A limit of 1 gives a short pause between
  // requests that the user does not notice.
  readonly limiter = pThrottle({ limit: 1, strict: true, interval: 150 })

  constructor(
    private readonly fetch: Fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  /** Plain fetch: legacy's calls to this fixed public host are unguarded (providers/Audnexus.js:55, 82, 158). */
  private get(url: string): () => Promise<Raw> {
    return this.limiter(() => httpGet(this.fetch, url))
  }

  authorASINsRequest(name: string, region?: string): Promise<Raw> {
    const searchParams = new URLSearchParams()
    searchParams.set('name', name)
    if (region) searchParams.set('region', region)

    const authorRequestUrl = `${this.baseUrl}/authors?${searchParams.toString()}`
    logger.info(`[Audnexus] Searching for author "${authorRequestUrl}"`)

    return this.processRequest(this.get(authorRequestUrl))
      .then((data) => data || [])
      .catch((error) => {
        logger.error(`[Audnexus] Author ASIN request failed for ${name}`, messageOf(error))
        return []
      })
  }

  authorRequest(asin: string, region?: string): Promise<Raw> | null {
    if (!isValidASIN(asin?.toUpperCase?.())) {
      logger.error(`[Audnexus] Invalid ASIN ${asin}`)
      return null
    }
    asin = encodeURIComponent(asin.toUpperCase())

    const authorRequestUrl = new URL(`${this.baseUrl}/authors/${asin}`)
    if (region) authorRequestUrl.searchParams.set('region', region)
    logger.info(`[Audnexus] Searching for author "${authorRequestUrl}"`)

    return this.processRequest(this.get(authorRequestUrl.toString())).catch((error) => {
      logger.error(`[Audnexus] Author request failed for ${asin}`, messageOf(error))
      return null
    })
  }

  async findAuthorByASIN(asin: string, region?: string): Promise<AuthorSearchObj | null> {
    const author = await this.authorRequest(asin, region)
    return author ? { asin: author.asin, description: author.description, image: author.image || null, name: author.name } : null
  }

  async findAuthorByName(name: string, region?: string, maxLevenshtein = 3): Promise<AuthorSearchObj | null> {
    logger.debug(`[Audnexus] Looking up author by name ${name}`)
    const authorAsinObjs = await this.authorASINsRequest(name, region)

    let closestMatch: Raw = null
    authorAsinObjs.forEach((authorAsinObj: Raw) => {
      authorAsinObj.levenshteinDistance = levenshteinDistance(authorAsinObj.name, name)
      if (!closestMatch || closestMatch.levenshteinDistance > authorAsinObj.levenshteinDistance) closestMatch = authorAsinObj
    })
    if (!closestMatch || closestMatch.levenshteinDistance > maxLevenshtein) return null

    const author = await this.authorRequest(closestMatch.asin, region)
    if (!author) return null
    return { asin: author.asin, description: author.description, image: author.image || null, name: author.name }
  }

  getChaptersByASIN(asin: string, region?: string): Promise<Raw> {
    logger.debug(`[Audnexus] Get chapters for ASIN ${asin}/${region}`)

    asin = encodeURIComponent(asin.toUpperCase())
    const chaptersRequestUrl = new URL(`${this.baseUrl}/books/${asin}/chapters`)
    if (region) chaptersRequestUrl.searchParams.set('region', region)

    return this.processRequest(this.get(chaptersRequestUrl.toString())).catch((error) => {
      logger.error(`[Audnexus] Chapter ASIN request failed for ${asin}/${region}`, messageOf(error))
      return null
    })
  }

  /** Legacy `_processRequest`: on a 429, waits `retry-after` seconds (5 when missing) and sends the request again. */
  async processRequest(request: () => Promise<Raw>): Promise<Raw> {
    try {
      return await request()
    } catch (error) {
      if (error instanceof HttpError && error.response?.status === 429) {
        const retryAfter = parseInt(error.response.headers.get('retry-after') ?? '', 10) || 5
        logger.warn(`[Audnexus] Rate limit exceeded. Retrying in ${retryAfter} seconds.`)
        await this.sleep(retryAfter * 1000)
        return this.processRequest(request)
      }
      throw error
    }
  }
}
