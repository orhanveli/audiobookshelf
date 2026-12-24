import type { BaseDeps } from '../deps'
import { AuthorFinder } from '../services/metadata/author-finder'
import { BookFinder } from '../services/metadata/book-finder'
import { CustomProviders } from '../services/metadata/custom-providers'
import { findMatchingEpisodesInFeed, getPodcastFeed } from '../lib/podcast-feed'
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
  /** `Scanner.quickMatchLibraryItem` (`Scanner.js:37`); `items` is `deps.areas.items` at request time. */
  quickMatchLibraryItem(items: MatchItems, item: LibraryItemExpanded, options?: QuickMatchOptions): Promise<QuickMatchResult>
  /** `Scanner.quickMatchPodcastEpisodes` (`:384`), used by A6: updates the item's episodes in place, answers how many changed. */
  quickMatchPodcastEpisodes(item: LibraryItemExpanded, options: { overrideDetails?: boolean }): Promise<number>
  /** `Scanner.matchLibraryItems` (`:497`): the A7 route, and Plan 3's scanner. */
  matchLibraryItems(items: MatchItems, library: LibraryWithFolders): Promise<void>
  /** Counts `run` as one match in `isMatching`: a batch also between its items. */
  whileMatching<T>(run: () => Promise<T>): Promise<T>
  /** True while any of the matches above or an author match runs: a restore is refused meanwhile, since a match writes rows it read before. */
  isMatching(): boolean
}

/** `fetchFn` reaches the providers' public hosts and the custom provider URL; tests pass a replaying one. */
export function createMetadataArea(base: BaseDeps, fetchFn: Fetch = fetch, podcastFeeds: PodcastFeedReader = { getPodcastFeed: (url) => getPodcastFeed(url, base.config), findMatchingEpisodesInFeed }): MetadataArea {
  // One Audnexus for every finder: legacy's singleton, so its request throttle is shared.
  const audnexus = new Audnexus(fetchFn)
  const bookFinder = new BookFinder({ db: base.db, fetch: fetchFn, audnexus })
  const podcastFinder = new PodcastFinder(new ITunes(fetchFn))
  const quickMatch = new QuickMatch({ db: base.db, settings: base.settings, libraryItems: base.libraryItems, filterData: base.filterData, ports: base.ports, bookFinder, podcastFinder, podcastFeeds })
  let matches = 0
  const whileMatching = async <T>(run: () => Promise<T>): Promise<T> => {
    matches++
    try {
      return await run()
    } finally {
      matches--
    }
  }
  return {
    bookFinder,
    customProviders: new CustomProviders({ db: base.db, bookFinder }),
    authorFinder: new AuthorFinder(audnexus),
    podcastFinder,
    quickMatchLibraryItem: (items, item, options) => whileMatching(() => quickMatch.quickMatchLibraryItem(items, item, options)),
    quickMatchPodcastEpisodes: (item, options) => whileMatching(() => quickMatch.quickMatchPodcastEpisodes(item, options)),
    matchLibraryItems: (items, library) => whileMatching(() => quickMatch.matchLibraryItems(items, library)),
    whileMatching,
    isMatching: () => matches > 0
  }
}
