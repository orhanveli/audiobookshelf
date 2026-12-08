import { Hono } from 'hono'
import type { AppConfig } from './config'
import type { Db } from './db'
import type { users } from './db/schema'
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
import { systemRoutes } from './routes/system'
import type { LibraryService, LibraryWithFolders } from './services/libraries'
import type { SettingsService } from './services/settings'
import type { AuthedUser, TokenService } from './services/tokens'
import type { UserService } from './services/users'
import type { Database } from 'bun:sqlite'

export type UserRow = typeof users.$inferSelect

export interface AppDeps {
  config: AppConfig
  db: Db
  sqlite: Database
  settings: SettingsService
  users: UserService
  libraries: LibraryService
  tokens: TokenService
}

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

  app.route(deps.config.routerBasePath, systemRoutes)
  app.route(deps.config.routerBasePath, authRoutes(deps))
  app.route(`${deps.config.routerBasePath}/api`, apiRouter(deps))
  app.notFound((c) => implicitOptions(app, c) ?? notFound(c))
  // A handler must never throw on purpose (use legacy's status and body). If one does, answer with what Express's finalhandler
  // writes for an error in production, not Hono's default plain-text 500. Legacy's async handlers would instead end in
  // `unhandledRejection` and exit the process; that deviation is in PORTING.md. The error text is logged, never sent.
  app.onError((error, c) => {
    logger.error(`[Server] Unhandled error in ${c.req.method} ${c.req.path}`, error)
    return errorPage(c, 500, 'Internal Server Error')
  })
  return app
}
