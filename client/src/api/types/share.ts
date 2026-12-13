import type { MediaItemShare } from './misc'
import type { AudioTrackJson } from './player'
import type { PlaybackSession } from './playback-session'

/** `GET /public/share/:slug`: the share with the visitor's share playback session (`share_session_id` cookie). */
export interface PublicMediaItemShare extends MediaItemShare {
  playbackSession: Omit<PlaybackSession, 'audioTracks'> & { audioTracks?: AudioTrackJson[]; coverAspectRatio?: number }
}
