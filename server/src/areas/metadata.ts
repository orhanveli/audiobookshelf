import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A7 metadata (search, providers, custom providers, match): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface MetadataArea extends AreaBag {}

export function createMetadataArea(_base: BaseDeps): MetadataArea {
  return {}
}
