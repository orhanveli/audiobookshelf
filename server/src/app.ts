import { Hono } from 'hono'
import type { AppConfig } from './config'
import type { Db } from './db'
import type { users } from './db/schema'
import { withBasePath } from './http/base-path'
import { cors } from './http/cors'
import { expressEtag } from './http/etag'
import { implicitOptions } from './http/implicit-options'
import { notFound } from './http/not-found'
import { parityHeaders } from './http/parity-headers'
import { systemRoutes } from './routes/system'
import type { SettingsService } from './services/settings'
import type { Database } from 'bun:sqlite'

export type UserRow = typeof users.$inferSelect

export interface AppDeps {
  config: AppConfig
  db: Db
  sqlite: Database
  settings: SettingsService
}

export type AppEnv = { Variables: { user?: UserRow; deps: AppDeps; skipEtag?: boolean } }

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

  app.route(deps.config.routerBasePath, systemRoutes)
  app.notFound((c) => implicitOptions(app, c) ?? notFound(c))
  return app
}
