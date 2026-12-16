import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'
import { adminRoutes } from './admin'
import { collectionsFeedsRoutes } from './collections-feeds'
import { itemRoutes } from './items'
import { libraryRoutes } from './libraries'
import { metadataRoutes } from './metadata'
import { playbackRoutes } from './playback'
import { podcastRoutes } from './podcasts'
import { usersAuthRoutes } from './users-auth'

/**
 * Mounted at `<base>/api`, behind `authMiddleware` (which `createApp` registers first). One router per area, in legacy ApiRouter
 * order (it decides the `Allow` list of OPTIONS), adjusted where a later area's literal path must win over an earlier area's
 * `:param`: playback (`/users/online`) comes before users-auth (`/users/:id`). Areas add routes to their own router, never here.
 */
export function apiRouter(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .route('/', libraryRoutes(deps))
    .route('/', itemRoutes(deps))
    .route('/', playbackRoutes(deps))
    .route('/', usersAuthRoutes(deps))
    .route('/', collectionsFeedsRoutes(deps))
    .route('/', adminRoutes(deps))
    .route('/', podcastRoutes(deps))
    .route('/', metadataRoutes(deps))
}
