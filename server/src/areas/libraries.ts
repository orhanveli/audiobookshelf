import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A1 libraries: the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface LibrariesArea extends AreaBag {}

export function createLibrariesArea(_base: BaseDeps): LibrariesArea {
  return {}
}
