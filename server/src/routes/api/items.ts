import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A2 items: `/items`, `/authors`, `/series`, `/cache`, `/upload` and the item files and covers. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function itemRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
