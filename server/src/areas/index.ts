import type { BaseDeps } from '../deps'
import { createAdminArea, type AdminArea } from './admin'
import { createCollectionsFeedsArea, type CollectionsFeedsArea } from './collections-feeds'
import { createItemsArea, type ItemsArea } from './items'
import { createLibrariesArea, type LibrariesArea } from './libraries'
import { createMetadataArea, type MetadataArea } from './metadata'
import { createPlaybackArea, type PlaybackArea } from './playback'
import { createPodcastsArea, type PodcastsArea } from './podcasts'
import { createUsersAuthArea, type UsersAuthArea } from './users-auth'

/** What every area's service bag may do at startup (A8 starts `DailyLogManager` here). */
export interface AreaBag {
  init?(): Promise<void>
}

/** One service bag per Plan 2 area, `deps.areas.<key>`. Key order is init order. */
export interface AreaServices {
  libraries: LibrariesArea
  items: ItemsArea
  usersAuth: UsersAuthArea
  playback: PlaybackArea
  collectionsFeeds: CollectionsFeedsArea
  podcasts: PodcastsArea
  metadata: MetadataArea
  admin: AdminArea
}

/** Builds every bag from `base` alone; a bag reaches another area only through `deps.areas` at request time, so build order never matters. */
export function createAreas(base: BaseDeps): AreaServices {
  return {
    libraries: createLibrariesArea(base),
    items: createItemsArea(base),
    usersAuth: createUsersAuthArea(base),
    playback: createPlaybackArea(base),
    collectionsFeeds: createCollectionsFeedsArea(base),
    podcasts: createPodcastsArea(base),
    metadata: createMetadataArea(base),
    admin: createAdminArea(base)
  }
}

/** Awaits each bag's `init()` one after the other, in `AreaServices` key order; a rejection fails startup. */
export async function initAreas(areas: AreaServices): Promise<void> {
  for (const bag of Object.values(areas) as AreaBag[]) await bag.init?.()
}
