import type { BaseDeps } from '../deps'
import { PlaybackSessionService } from '../services/playback/sessions'
import type { AreaBag } from '.'

/** A4 playback (sessions, play, `/hls`, `/public`, shares): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface PlaybackArea extends AreaBag {
  /** Legacy `PlaybackSessionManager`: open sessions, their streams, `closeStaleOpenSessions` (Plan 3 cron), `removeSession`. */
  playbackSessions: PlaybackSessionService
}

export function createPlaybackArea(base: BaseDeps): PlaybackArea {
  const playbackSessions = new PlaybackSessionService({ db: base.db, ports: base.ports, libraryItems: base.libraryItems })
  return {
    playbackSessions,
    // Legacy `Database.cleanDatabase` removes sessions of 3 seconds or less at startup (P2-R11).
    init: () => playbackSessions.removeShortSessions()
  }
}
