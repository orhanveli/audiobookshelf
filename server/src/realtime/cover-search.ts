import { logger } from '../lib/logger'
import type { PortContext } from '../ports/context'

export interface CoverSearchQuery {
  title: string
  author?: string
  provider?: string
  podcast?: boolean
}
export interface CoverSearchResult {
  provider: string
  covers: string[]
  total: number
}

const errorOf = (name: string, message: string) => Object.assign(new Error(message), { name })

/**
 * Legacy `CoverSearchManager` (`managers/CoverSearchManager.js`): a cover search streamed per provider over the socket
 * (`search_covers`, P3-R2), on A7's finders read from `deps().areas.metadata` at call time.
 */
export class CoverSearch {
  private readonly activeSearches = new Map<string, AbortController>()
  readonly providerTimeout = 10000

  constructor(private readonly ctx: PortContext) {}

  async startSearch(
    requestId: string,
    query: CoverSearchQuery,
    onResult: (r: CoverSearchResult) => void,
    onComplete: () => void,
    onError: (provider: string, message: string) => void
  ): Promise<void> {
    if (this.activeSearches.has(requestId)) {
      logger.warn(`[CoverSearchManager] Search with requestId ${requestId} already exists`)
      return
    }
    const abortController = new AbortController()
    this.activeSearches.set(requestId, abortController)
    logger.info(`[CoverSearchManager] Starting search ${requestId} with params:`, query)

    try {
      const { title, author, provider, podcast } = query
      if (podcast) await this.searchPodcastCovers(title, abortController.signal, onResult, onError)
      else await this.searchBookCovers(provider, title, author, abortController.signal, onResult, onError)
      if (!abortController.signal.aborted) onComplete()
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        logger.info(`[CoverSearchManager] Search ${requestId} was cancelled`)
      } else {
        logger.error(`[CoverSearchManager] Search ${requestId} failed:`, error)
        // Legacy calls `onError(error.message)`: the message lands in the provider slot. Unreachable, both searches catch their own errors.
        onError((error as Error).message, undefined as unknown as string)
      }
    } finally {
      this.activeSearches.delete(requestId)
    }
  }

  cancelSearch(requestId: string): boolean {
    const abortController = this.activeSearches.get(requestId)
    if (!abortController) return false
    logger.info(`[CoverSearchManager] Cancelling search ${requestId}`)
    abortController.abort()
    this.activeSearches.delete(requestId)
    return true
  }

  /** For `SocketService.stop()`: aborts every running search (each clears its provider timers and reports nothing). Legacy never calls its `cancelAllSearches`, so no log line. */
  abortAll(): void {
    for (const abortController of this.activeSearches.values()) abortController.abort()
    this.activeSearches.clear()
  }

  private async searchPodcastCovers(title: string, signal: AbortSignal, onResult: (r: CoverSearchResult) => void, onError: (provider: string, message: string) => void) {
    try {
      const results = await this.executeWithTimeout(() => this.ctx.deps().areas.metadata.podcastFinder.findCovers(title), signal)
      if (signal.aborted) return
      const covers = extractCoversFromResults(results)
      if (covers.length > 0) onResult({ provider: 'itunes', covers, total: covers.length })
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        logger.error('[CoverSearchManager] Podcast search failed:', error)
        onError('itunes', (error as Error).message)
      }
    }
  }

  private async searchBookCovers(provider: string | undefined, title: string, author: string | undefined, signal: AbortSignal, onResult: (r: CoverSearchResult) => void, onError: (provider: string, message: string) => void) {
    const bookFinder = this.ctx.deps().areas.metadata.bookFinder
    const providers = provider === 'all' ? [...bookFinder.providers] : provider === 'best' ? ['google', 'fantlab', 'audible'] : [provider as string]
    logger.debug(`[CoverSearchManager] Searching ${providers.length} providers in parallel`)

    const searches = providers.map(async (providerName) => {
      if (signal.aborted) return
      try {
        const results = await this.executeWithTimeout(() => bookFinder.search(null, providerName, title, author || ''), signal)
        if (signal.aborted) return
        const covers = extractCoversFromResults(results)
        logger.debug(`[CoverSearchManager] Found ${covers.length} covers from ${providerName}`)
        if (covers.length > 0) onResult({ provider: providerName, covers, total: covers.length })
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          logger.warn(`[CoverSearchManager] Provider ${providerName} failed:`, (error as Error).message)
          onError(providerName, (error as Error).message)
        }
      }
    })
    await Promise.allSettled(searches)
  }

  /** Legacy `executeWithTimeout`: rejects with `TimeoutError` after `providerTimeout` or `AbortError` on cancel; `fn` itself is not stopped. */
  private executeWithTimeout<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(errorOf('AbortError', 'Search cancelled'))
      const cleanup = () => {
        clearTimeout(timeoutId)
        signal.removeEventListener('abort', onAbort)
      }
      const timeoutId = setTimeout(() => {
        cleanup()
        reject(errorOf('TimeoutError', 'Provider timeout'))
      }, this.providerTimeout)
      const onAbort = () => {
        cleanup()
        reject(errorOf('AbortError', 'Search cancelled'))
      }
      signal.addEventListener('abort', onAbort)
      const fail = (error: unknown) => {
        cleanup()
        reject(error)
      }
      try {
        fn().then((result) => {
          cleanup()
          resolve(result)
        }, fail)
      } catch (error) {
        fail(error)
      }
    })
  }
}

/** Legacy `extractCoversFromResults`: strings, `covers` arrays and `cover` of every result, de-duplicated in first-seen order. */
function extractCoversFromResults(results: unknown): string[] {
  const covers: unknown[] = []
  if (!Array.isArray(results)) return []
  for (const result of results) {
    if (typeof result === 'string') covers.push(result)
    if (Array.isArray(result.covers)) covers.push(...result.covers)
    if (result.cover) covers.push(result.cover)
  }
  return [...new Set(covers)] as string[]
}
