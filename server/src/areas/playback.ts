import type { BaseDeps } from '../deps'
import type { AreaBag } from '.'

/** A4 playback (sessions, play, `/hls`, `/public`, shares): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface PlaybackArea extends AreaBag {}

export function createPlaybackArea(_base: BaseDeps): PlaybackArea {
  return {}
}
