import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'

/** A4 `/public/...` (shares), mounted at `<base>/public`. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function publicRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
