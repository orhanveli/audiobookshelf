import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A3 users and auth (me, users, API keys, OIDC, auth settings): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface UsersAuthArea extends AreaBag {}

export function createUsersAuthArea(_base: BaseDeps): UsersAuthArea {
  return {}
}
