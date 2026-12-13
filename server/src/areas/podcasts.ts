import type { BaseDeps } from '../deps'
import { findMatchingEpisodesInFeed, getPodcastFeed } from '../lib/podcast-feed'
import { PodcastCheckNewService } from '../services/podcasts/check-new'
import { PodcastCreateService } from '../services/podcasts/create'
import { PodcastEpisodeService } from '../services/podcasts/episodes'
import type { AreaBag } from '.'

/** A6 podcasts: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface PodcastsArea extends AreaBag {
  create: PodcastCreateService
  episodes: PodcastEpisodeService
  /** Also for Plan 3's podcast cron: legacy `PodcastManager.checkPodcastForNewEpisodes`. */
  checkNew: PodcastCheckNewService
  /** For other areas (A7 episode matching, Plan 3 episode checks): legacy `podcastUtils.getPodcastFeed`; pass `deps.config`. */
  getPodcastFeed: typeof getPodcastFeed
  /** For other areas (A7): legacy `podcastUtils.findMatchingEpisodesInFeed`. */
  findMatchingEpisodesInFeed: typeof findMatchingEpisodesInFeed
}

export function createPodcastsArea(base: BaseDeps): PodcastsArea {
  return { create: new PodcastCreateService(base), episodes: new PodcastEpisodeService(base), checkNew: new PodcastCheckNewService(base), getPodcastFeed, findMatchingEpisodesInFeed }
}
