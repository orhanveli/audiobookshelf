import type { BaseDeps } from '../deps'
import { AuthorFinder } from '../services/metadata/author-finder'
import { BookFinder } from '../services/metadata/book-finder'
import { CustomProviders } from '../services/metadata/custom-providers'
import { QuickMatch, type MatchItems, type PodcastFeedReader, type QuickMatchOptions, type QuickMatchResult } from '../services/metadata/quick-match'
import type { LibraryWithFolders } from '../services/libraries'
import type { LibraryItemExpanded } from '../services/library-items'
import type { Fetch } from '../services/metadata/http'
import { PodcastFinder } from '../services/metadata/podcast-finder'
import { Audnexus } from '../services/metadata/providers/audnexus'
import { ITunes } from '../services/metadata/providers/itunes'
import type { AreaBag } from '.'

/** A7 metadata (search, providers, custom providers, match): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface MetadataArea extends AreaBag {
  /** Legacy `finders/BookFinder.js` (one instance, like legacy's module singleton). */
  bookFinder: BookFinder
  authorFinder: AuthorFinder
  podcastFinder: PodcastFinder
  /** Custom metadata provider rows and the `/search/providers` list. */
  customProviders: CustomProviders
  quickMatch: QuickMatch
  /** `Scanner.quickMatchLibraryItem` (`Scanner.js:37`); `items` is `deps.areas.items` at request time. */
  quickMatchLibraryItem(items: MatchItems, item: LibraryItemExpanded, options?: QuickMatchOptions): Promise<QuickMatchResult>
  /** `Scanner.quickMatchPodcastEpisodes` (`:384`), used by A6: updates the item's episodes in place, answers how many changed. */
  quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: { overrideDetails?: boolean }): Promise<number>
  /** `Scanner.matchLibraryItems` (`:497`): the A7 route, and Plan 3's scanner. */
  matchLibraryItems(items: MatchItems, library: LibraryWithFolders): Promise<void>
}

// shortcut: A6's `lib/podcast-feed.ts` is not on this branch yet; wire `getPodcastFeed(url, base.config)` and `findMatchingEpisodesInFeed` here at the A7 merge (carry).
const podcastFeedsNotWired: PodcastFeedReader = {
  getPodcastFeed: () => Promise.reject(new Error('[Scanner] podcast feed reader not wired (A6 lib/podcast-feed.ts)')),
  findMatchingEpisodesInFeed: () => null
}

/** `fetchFn` reaches the providers' public hosts and the custom provider URL; tests pass a replaying one. */
export function createMetadataArea(base: BaseDeps, fetchFn: Fetch = fetch, podcastFeeds: PodcastFeedReader = podcastFeedsNotWired): MetadataArea {
  // One Audnexus for every finder: legacy's singleton, so its request throttle is shared.
  const audnexus = new Audnexus(fetchFn)
  const bookFinder = new BookFinder({ db: base.db, fetch: fetchFn, audnexus })
  const podcastFinder = new PodcastFinder(new ITunes(fetchFn))
  const quickMatch = new QuickMatch({ db: base.db, settings: base.settings, libraryItems: base.libraryItems, filterData: base.filterData, ports: base.ports, bookFinder, podcastFinder, podcastFeeds })
  return {
    bookFinder,
    customProviders: new CustomProviders({ db: base.db, bookFinder }),
    authorFinder: new AuthorFinder(audnexus),
    podcastFinder,
    quickMatch,
    quickMatchLibraryItem: (items, item, options) => quickMatch.quickMatchLibraryItem(items, item, options),
    quickMatchPodcastEpisodes: (item, options) => quickMatch.quickMatchPodcastEpisodes(item, options),
    matchLibraryItems: (items, library) => quickMatch.matchLibraryItems(items, library)
  }
}
