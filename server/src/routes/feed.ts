import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'

/** A5 `/feed/...` (RSS feeds), mounted at `<base>`: its routes carry the `/feed` prefix. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function feedRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
