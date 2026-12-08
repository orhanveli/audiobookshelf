import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A6 podcasts: `/podcasts`. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function podcastRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
