import type { BaseDeps } from '../deps'
import { AuthorFinder } from '../services/metadata/author-finder'
import { BookFinder } from '../services/metadata/book-finder'
import { CustomProviders } from '../services/metadata/custom-providers'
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
}

/** `fetchFn` reaches the providers' public hosts and the custom provider URL; tests pass a replaying one. */
export function createMetadataArea(base: BaseDeps, fetchFn: Fetch = fetch): MetadataArea {
  // One Audnexus for every finder: legacy's singleton, so its request throttle is shared.
  const audnexus = new Audnexus(fetchFn)
  const bookFinder = new BookFinder({ db: base.db, fetch: fetchFn, audnexus })
  return {
    bookFinder,
    customProviders: new CustomProviders({ db: base.db, bookFinder }),
    authorFinder: new AuthorFinder(audnexus),
    podcastFinder: new PodcastFinder(new ITunes(fetchFn))
  }
}
