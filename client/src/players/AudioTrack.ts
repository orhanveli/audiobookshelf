import type { AudioTrackJson } from '@/api/types/player'

/** Legacy `players/AudioTrack.js`. Media URLs never carry a token: `/public/session/…` is authorized by the session id. */
export default class AudioTrack {
  index: number
  startOffset: number
  duration: number
  title: string
  contentUrl: string | null
  mimeType: string
  metadata: Record<string, unknown>
  sessionId: string
  routerBasePath: string
  sessionTrackUrl: string

  constructor(track: Partial<AudioTrackJson> & Pick<AudioTrackJson, 'mimeType'>, sessionId: string, routerBasePath: string | null | undefined) {
    this.index = track.index || 0
    this.startOffset = track.startOffset || 0 // Total time of all previous tracks
    this.duration = track.duration || 0
    this.title = track.title || ''
    this.contentUrl = track.contentUrl || null
    this.mimeType = track.mimeType
    this.metadata = track.metadata || {}

    this.sessionId = sessionId
    this.routerBasePath = routerBasePath || ''
    if (this.contentUrl?.startsWith('/hls')) {
      this.sessionTrackUrl = this.contentUrl
    } else {
      this.sessionTrackUrl = `/public/session/${sessionId}/track/${this.index}`
    }
  }

  /** Used for CastPlayer. Legacy dev builds used `process.env.serverUrl`; here dev goes through the Vite proxy, so the origin is right in both. */
  get fullContentUrl(): string {
    return `${window.location.origin}${this.routerBasePath}${this.sessionTrackUrl}`
  }

  /** Used for LocalPlayer */
  get relativeContentUrl(): string {
    return `${this.routerBasePath}${this.sessionTrackUrl}`
  }
}
