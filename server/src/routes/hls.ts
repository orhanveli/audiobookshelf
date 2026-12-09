import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { AppDeps } from '../deps'

/** A4 `/hls/:stream/:file`, mounted at `<base>/hls`. Pre-mounted in `app.ts` (S4); the area adds its routes here. */
export function hlsRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
