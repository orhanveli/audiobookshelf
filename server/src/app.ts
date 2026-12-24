import { Hono } from 'hono'
import type { AppDeps } from './deps'
import { authMiddleware } from './auth/middleware'
import { bodyParser } from './http/body'
import { withBasePath } from './http/base-path'
import { cors } from './http/cors'
import { expressEtag } from './http/etag'
import { implicitOptions } from './http/implicit-options'
import { errorPage, notFound } from './http/not-found'
import { parityHeaders } from './http/parity-headers'
import { logger } from './lib/logger'
import { authRoutes } from './routes/auth'
import { apiRouter } from './routes/api'
import { clientRoutes } from './routes/client'
import { feedRoutes } from './routes/feed'
import { hlsRoutes } from './routes/hls'
import { oidcRoutes } from './routes/oidc'
import { publicRoutes } from './routes/public'
import { systemRoutes } from './routes/system'
import type { LibraryWithFolders } from './services/libraries'
import type { AuthedUser } from './services/tokens'

export type AppEnv = {
  /** `server` is Bun's, passed by `index.ts` as `app.fetch(request, { server })`; only used to read the peer address. */
  Bindings: { server?: Bun.Server<undefined> }
  Variables: { user?: AuthedUser; deps: AppDeps; skipEtag?: boolean; library?: LibraryWithFolders; body: Record<string, unknown> }
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>({ getPath: withBasePath(deps.config.routerBasePath) })

  app.use(async (c, next) => {
    c.set('deps', deps)
    await next()
  })
  app.use(parityHeaders)
  // Express generates a weak ETag for every res.send body and answers 304 on a fresh GET/HEAD.
  app.use(expressEtag)
  app.use(cors)
  app.use(bodyParser)
  // Auth runs before route matching, so an unknown /api path is 401 for anonymous requests (as in legacy).
  app.use(`${deps.config.routerBasePath}/api/*`, authMiddleware)

  app.route(deps.config.routerBasePath, systemRoutes(deps))
  app.route(deps.config.routerBasePath, authRoutes(deps))
  app.route(`${deps.config.routerBasePath}/api`, apiRouter(deps))
  // Plan 2 area routers outside /api (A4 hls/public, A5 feed, A3 oidc); pre-mounted so the areas never edit this file.
  app.route(`${deps.config.routerBasePath}/hls`, hlsRoutes(deps))
  app.route(`${deps.config.routerBasePath}/public`, publicRoutes(deps))
  app.route(deps.config.routerBasePath, feedRoutes(deps))
  app.route(deps.config.routerBasePath, oidcRoutes(deps))
  // Last: it answers every page path no route above has taken.
  app.route(deps.config.routerBasePath, clientRoutes(deps))
  app.notFound((c) => implicitOptions(app, c) ?? notFound(c))
  // A handler must never throw on purpose (use legacy's status and body). If one does, answer with what Express's finalhandler
  // writes for an error in production, not Hono's default plain-text 500. Legacy's async handlers would instead end in
  // `unhandledRejection` and exit the process; that deviation is in porting/foundation.md. The error text is logged, never sent.
  app.onError((error, c) => {
    // The client went away, or the stop cut it off, while its body was being read. Nobody gets this answer.
    if (error.name === 'AbortError' && c.req.raw.signal.aborted) logger.debug(`[Server] ${c.req.method} ${c.req.path}: the connection was closed before the request had arrived`)
    else logger.error(`[Server] Unhandled error in ${c.req.method} ${c.req.path}`, error)
    return errorPage(c, 500, 'Internal Server Error')
  })
  return app
}
