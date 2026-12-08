import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A5 collections, playlists and RSS feeds: `/collections`, `/playlists`, `/feeds`. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function collectionsFeedsRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
