import { Hono } from 'hono'
import type { AppDeps, AppEnv } from '../../app'
import { libraryRoutes } from './libraries'

/**
 * Mounted at `<base>/api`, behind `authMiddleware` (which `createApp` registers first). Each API area adds a
 * `<area>.ts` router here, in the order legacy's ApiRouter registers them (it decides the `Allow` list of OPTIONS).
 */
export function apiRouter(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>().route('/', libraryRoutes(deps))
}
