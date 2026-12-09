import type { LibraryItem } from './library-item'
import type { PlaybackSession } from './playback-session'

/** Legacy `AudioTrack.toJSON()` (server `objects/files/AudioTrack.js`), as `POST /api/items/:id/play` returns it. */
export interface AudioTrackJson {
  index: number
  startOffset: number
  duration: number
  title: string
  contentUrl: string
  mimeType: string
  codec?: string | null
  metadata?: Record<string, unknown> | null
}

/** `POST /api/items/:id/play[/:episodeId]`: the session with its tracks (and the item, for sessions opened on init). */
export interface PlaySession extends Omit<PlaybackSession, 'audioTracks' | 'libraryItem'> {
  audioTracks: AudioTrackJson[]
  libraryItem?: LibraryItem
}

/** Body of `POST /api/items/:id/play[/:episodeId]` (legacy `PlayerHandler.prepare`). */
export interface PlayRequest {
  deviceInfo: { clientName: 'Abs Web'; deviceId: string }
  supportedMimeTypes: string[]
  mediaPlayer: 'chromecast' | 'html5'
  forceTranscode: boolean
  forceDirectPlay: boolean
}

/** Body of `POST /api/session/:id/sync` and `/close`. */
export interface SessionSyncData {
  timeListened: number
  currentTime: number
}
