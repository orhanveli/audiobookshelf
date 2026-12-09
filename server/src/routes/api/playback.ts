import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A4 playback: `/users/online`, `/items/:id/play*`, `/sessions`, `/session`, `/share`. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function playbackRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
