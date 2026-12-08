import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A6 podcasts: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface PodcastsArea extends AreaBag {}

export function createPodcastsArea(_base: BaseDeps): PodcastsArea {
  return {}
}
