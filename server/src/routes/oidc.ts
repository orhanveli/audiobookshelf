import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'

/** A3 `/auth/openid...`, mounted at `<base>`: its routes carry the `/auth/openid` prefix. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function oidcRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
