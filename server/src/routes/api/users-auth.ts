import { Hono } from 'hono'
import type { AppEnv } from '../../app'
import type { AppDeps } from '../../deps'

/** A3 users and auth: `/me`, `/users`, `/api-keys`, `/auth-settings`. Pre-mounted in `routes/api/index.ts` (S4); the area adds its routes here. */
export function usersAuthRoutes(deps: AppDeps): Hono<AppEnv> {
  return new Hono<AppEnv>()
}
