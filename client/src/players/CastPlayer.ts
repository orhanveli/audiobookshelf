import type { LibraryItem } from '@/api/types/library-item'
import { castCoverUrl, castFramework, getRemotePlayer, type RemotePlayer, type RemotePlayerController } from '@/lib/chromecast'
import type AudioTrack from './AudioTrack'
import { buildCastLoadRequest, castLoadMedia } from './castUtils'
import { PlayerEmitter } from './emitter'

/** Legacy `players/CastPlayer.js`: drives the receiver through the SDK's RemotePlayer (direct play only). */
export default class CastPlayer extends PlayerEmitter {
  player: RemotePlayer | null = null
  playerController: RemotePlayerController | null = null
  libraryItem: LibraryItem | null = null
  audioTracks: AudioTrack[] = []
  currentTrackIndex = 0
  isHlsTranscode: boolean | null = null
  currentTime = 0
  playWhenReady = false
  defaultPlaybackRate = 1
  // TODO (legacy): Use canDisplayType on receiver to check mime types
  playableMimeTypes: string[] = []
  coverUrl = ''
  castPlayerState = 'IDLE'
  // Supported audio codecs for chromecast (legacy, unused)
  supportedAudioCodecs = ['opus', 'mp3', 'aac', 'flac', 'webma', 'wav']
  private onMediaInfoChanged = () => this.evtMediaInfoChanged()

  constructor() {
    super()
    this.initialize()
  }

  get currentTrack(): Partial<AudioTrack> {
    return this.audioTracks[this.currentTrackIndex] || {}
  }

  initialize(): void {
    const remote = getRemotePlayer()
    this.player = remote?.player ?? null
    this.playerController = remote?.controller ?? null
    this.playerController?.addEventListener(castFramework().RemotePlayerEventType.MEDIA_INFO_CHANGED, this.onMediaInfoChanged)
  }

  evtMediaInfoChanged(): void {
    // Use the current session to get an up to date media status.
    const session = castFramework().CastContext.getInstance().getCurrentSession()
    if (!session) return
    const media = session.getMediaSession()
    if (!media) return

    const currentItemId = media.media.itemId
    if (currentItemId && this.currentTrackIndex !== currentItemId - 1) {
      this.currentTrackIndex = currentItemId - 1
    }

    // TODO (legacy): Emit finished event
    if (media.playerState !== this.castPlayerState) {
      this.emit('stateChange', media.playerState)
      this.castPlayerState = media.playerState
    }
  }

  destroy(): void {
    // Legacy kept the listener; a stale one would keep switching state after the player is replaced.
    this.playerController?.removeEventListener(castFramework().RemotePlayerEventType.MEDIA_INFO_CHANGED, this.onMediaInfoChanged)
    this.playerController?.stop()
  }

  async set(libraryItem: LibraryItem, tracks: AudioTrack[], isHlsTranscode: boolean, startTime: number, playWhenReady = false): Promise<void> {
    this.libraryItem = libraryItem
    this.audioTracks = tracks
    this.isHlsTranscode = isHlsTranscode
    this.playWhenReady = playWhenReady
    this.currentTime = startTime
    this.coverUrl = castCoverUrl(libraryItem)

    const request = buildCastLoadRequest(libraryItem, this.coverUrl, this.audioTracks, this.currentTime, playWhenReady, this.defaultPlaybackRate)
    const castSession = castFramework().CastContext.getInstance().getCurrentSession()
    if (castSession) await castLoadMedia(castSession, request)
  }

  resetStream(_startTime: number): void {
    // Cast only direct play for now
  }

  playPause(): void {
    this.playerController?.playOrPause()
  }

  /** Legacy toggles here too (`playOrPause`), so play while playing pauses. */
  play(): void {
    this.playerController?.playOrPause()
  }

  /** Legacy toggles here too (`playOrPause`), so pause while paused plays. */
  pause(): void {
    this.playerController?.playOrPause()
  }

  getCurrentTime(): number {
    const currentTrackOffset = this.currentTrack.startOffset || 0
    return this.player ? currentTrackOffset + this.player.currentTime : 0
  }

  getDuration(): number {
    if (!this.audioTracks.length) return 0
    const lastTrack = this.audioTracks[this.audioTracks.length - 1]
    return lastTrack.startOffset + lastTrack.duration
  }

  setPlaybackRate(playbackRate: number): void {
    this.defaultPlaybackRate = playbackRate
  }

  async seek(time: number, playWhenReady: boolean): Promise<void> {
    if (!this.player || !this.libraryItem) return

    this.playWhenReady = playWhenReady
    const startOffset = this.currentTrack.startOffset ?? 0
    if (time < startOffset || time > startOffset + (this.currentTrack.duration ?? 0)) {
      // Change Track
      const request = buildCastLoadRequest(this.libraryItem, this.coverUrl, this.audioTracks, time, playWhenReady, this.defaultPlaybackRate)
      const castSession = castFramework().CastContext.getInstance().getCurrentSession()
      if (castSession) await castLoadMedia(castSession, request)
    } else {
      this.player.currentTime = Math.max(0, time - startOffset)
      this.playerController?.seek()
    }
  }

  setVolume(volume: number): void {
    if (!this.player) return
    this.player.volumeLevel = volume
    this.playerController?.setVolumeLevel()
  }
}
