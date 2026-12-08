import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A8 admin: settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function adminRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
