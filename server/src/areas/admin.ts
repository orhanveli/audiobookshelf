import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A8 admin (settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface AdminArea extends AreaBag {}

export function createAdminArea(_base: BaseDeps): AdminArea {
  return {}
}
