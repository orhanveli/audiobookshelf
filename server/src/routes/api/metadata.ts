import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A7 metadata: `/search`, `/custom-metadata-providers`, match. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function metadataRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
