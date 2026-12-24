import type { LibraryItem } from '@/api/types/library-item'
import type { PlayRequest, PlaySession, SessionSyncData } from '@/api/types/player'
import { routerBasePath } from '@/config'
import { Constants } from '@/lib/constants'
import { api } from '@/lib/http'
import { randomId } from '@/lib/random-id'
import { usePlayerStore } from '@/stores/player'
import { useUserSettings } from '@/stores/user-settings'
import AudioTrack from './AudioTrack'
import CastPlayer from './CastPlayer'
import type { PlayerState } from './emitter'
import LocalAudioPlayer from './LocalAudioPlayer'

/** What `PlayerHandler` calls back into (legacy reached into the `MediaPlayerContainer` component). `MediaPlayerContainer` implements it. */
export interface PlayerHandlerHost {
  setCurrentTime(time: number): void
  setDuration(duration: number): void
  setBufferTime(time: number): void
  setPlaying(isPlaying: boolean): void
  /** Legacy `ctx.playerLoading = …`. */
  setLoading(loading: boolean): void
  setMediaSession(): void
  mediaFinished(libraryItemId: string | null, episodeId: string | null): void
  showFailedProgressSyncs(): void
}

type Player = LocalAudioPlayer | CastPlayer

/** Legacy `players/PlayerHandler.js`: opens the playback session, picks the local or cast player and syncs progress. */
export default class PlayerHandler {
  host: PlayerHandlerHost
  libraryItem: LibraryItem | null = null
  episodeId: string | null = null
  displayTitle: string | null = null
  displayAuthor: string | null = null
  playWhenReady = false
  initialPlaybackRate = 1
  player: Player | null = null
  playerState: PlayerState = 'IDLE'
  isHlsTranscode = false
  currentSessionId: string | null = null
  /** Used for starting playback at a specific time (i.e. clicking bookmark from library item page) */
  startTimeOverride: number | undefined = undefined
  startTime = 0

  failedProgressSyncs = 0
  lastSyncTime = 0
  listeningTimeSinceSync = 0

  playInterval: ReturnType<typeof setInterval> | null = null

  constructor(host: PlayerHandlerHost) {
    this.host = host
  }

  get isCasting(): boolean {
    return usePlayerStore.getState().isCasting
  }
  get libraryItemId(): string | null {
    return this.libraryItem ? this.libraryItem.id : null
  }
  get isPlayingCastedItem(): boolean {
    return !!this.libraryItem && this.player instanceof CastPlayer
  }
  get isPlayingLocalItem(): boolean {
    return !!this.libraryItem && this.player instanceof LocalAudioPlayer
  }
  get playerPlaying(): boolean {
    return this.playerState === 'PLAYING'
  }
  get jumpForwardAmount(): number {
    return useUserSettings.getState().settings.jumpForwardAmount
  }
  get jumpBackwardAmount(): number {
    return useUserSettings.getState().settings.jumpBackwardAmount
  }

  setSessionId(sessionId: string | null): void {
    this.currentSessionId = sessionId
    usePlayerStore.getState().setPlaybackSessionId(sessionId)
  }

  load(libraryItem: LibraryItem, episodeId: string | null, playWhenReady: boolean, playbackRate: number, startTimeOverride?: number | null): void {
    this.libraryItem = libraryItem
    this.episodeId = episodeId
    this.playWhenReady = playWhenReady
    this.initialPlaybackRate = playbackRate

    this.startTimeOverride = startTimeOverride == null || isNaN(startTimeOverride) ? undefined : Number(startTimeOverride)

    if (!this.player) this.switchPlayer(playWhenReady)
    else void this.prepare()
  }

  switchPlayer(playWhenReady?: boolean): void {
    if (this.isCasting && !(this.player instanceof CastPlayer)) {
      console.log('[PlayerHandler] Switching to cast player')

      this.stopPlayInterval()
      this.playerStateChange('LOADING')

      this.startTime = this.player ? this.player.getCurrentTime() : this.startTime
      this.player?.destroy()
      this.player = new CastPlayer()
      this.setPlayerListeners()

      if (this.libraryItem) {
        // libraryItem was already loaded - prepare for cast
        this.playWhenReady = !!playWhenReady
        void this.prepare()
      }
    } else if (!this.isCasting && !(this.player instanceof LocalAudioPlayer)) {
      console.log('[PlayerHandler] Switching to local player')

      this.stopPlayInterval()
      this.playerStateChange('LOADING')

      this.player?.destroy()
      this.player = new LocalAudioPlayer()
      this.setPlayerListeners()

      if (this.libraryItem) {
        // libraryItem was already loaded - prepare for local play
        this.playWhenReady = !!playWhenReady
        void this.prepare()
      }
    }
  }

  setPlayerListeners(): void {
    const player = this.player!
    player.on('stateChange', (state) => this.playerStateChange(state))
    player.on('timeupdate', (time) => this.host.setCurrentTime(time))
    player.on('buffertimeUpdate', (time) => this.host.setBufferTime(time))
    player.on('error', () => this.playerError())
    player.on('finished', () => this.playerFinished())
  }

  playerError(): void {
    // Switch to HLS stream on error
    if (!this.isCasting && this.player instanceof LocalAudioPlayer) {
      console.log(`[PlayerHandler] Audio player error switching to HLS stream`)
      void this.prepare(true)
    }
  }

  playerFinished(): void {
    this.stopPlayInterval()

    const currentTime = this.player!.getCurrentTime()
    this.host.setCurrentTime(currentTime)

    // TODO (legacy): Add listening time between last sync and now?
    this.sendProgressSync(currentTime)

    this.host.mediaFinished(this.libraryItemId, this.episodeId)
  }

  playerStateChange(state: PlayerState): void {
    console.log('[PlayerHandler] Player state change', state)
    this.playerState = state

    if (this.playerState === 'PLAYING') {
      this.setPlaybackRate(this.initialPlaybackRate)
      this.startPlayInterval()
    } else {
      this.stopPlayInterval()
    }

    if (this.player) {
      if (this.playerState === 'LOADED' || this.playerState === 'PLAYING') {
        this.host.setDuration(this.getDuration())
      }
      if (this.playerState !== 'LOADING') {
        this.host.setCurrentTime(this.player.getCurrentTime())
      }
    }

    this.host.setPlaying(this.playerState === 'PLAYING')
    this.host.setLoading(this.playerState === 'LOADING')
  }

  getDeviceId(): string {
    let deviceId = localStorage.getItem('absDeviceId')
    if (!deviceId) {
      deviceId = randomId()
      localStorage.setItem('absDeviceId', deviceId)
    }
    return deviceId
  }

  async prepare(forceTranscode = false): Promise<void> {
    this.setSessionId(null) // Reset session
    const libraryItem = this.libraryItem!

    const payload: PlayRequest = {
      deviceInfo: {
        clientName: 'Abs Web',
        deviceId: this.getDeviceId()
      },
      supportedMimeTypes: this.player!.playableMimeTypes,
      mediaPlayer: this.isCasting ? 'chromecast' : 'html5',
      forceTranscode,
      forceDirectPlay: this.isCasting // TODO (legacy): add transcode support for chromecast
    }

    const path = this.episodeId ? `/api/items/${libraryItem.id}/play/${this.episodeId}` : `/api/items/${libraryItem.id}/play`
    const session = await api.post<PlaySession>(path, payload).catch((error: unknown) => {
      console.error('Failed to start stream', error)
      return null
    })
    // Legacy went on with an undefined session and threw a TypeError in the console.
    if (!session) return
    if (!this.player) {
      // Closed while the request ran: nobody else will close this session. Logout and an expired login remove the token: no request then.
      if (localStorage.getItem('token')) void this.postClose(session.id)
      return
    }
    // Another item was loaded meanwhile; the server closes this session when the same device opens the next.
    if (this.libraryItem !== libraryItem) return
    this.prepareSession(session)
  }

  prepareSession(session: PlaySession): void {
    this.failedProgressSyncs = 0
    this.startTime = this.startTimeOverride !== undefined ? this.startTimeOverride : session.currentTime
    this.setSessionId(session.id)
    this.displayTitle = session.displayTitle
    this.displayAuthor = session.displayAuthor

    console.log('[PlayerHandler] Preparing Session', session)

    const audioTracks = session.audioTracks.map((at) => new AudioTrack(at, session.id, routerBasePath))

    this.host.setLoading(true)
    this.isHlsTranscode = session.playMethod !== Constants.PlayMethod.DIRECTPLAY

    void this.player!.set(this.libraryItem!, audioTracks, this.isHlsTranscode, this.startTime, this.playWhenReady)

    // browser media session api
    this.host.setMediaSession()
  }

  closePlayer(): void {
    console.log('[PlayerHandler] Close Player')
    void this.sendCloseSession()
    this.resetPlayer()
  }

  resetPlayer(): void {
    this.player?.destroy()
    this.player = null
    this.playerState = 'IDLE'
    this.libraryItem = null
    this.setSessionId(null)
    this.startTime = 0
    this.stopPlayInterval()
  }

  resetStream(startTime: number, streamId: string): void {
    if (this.isHlsTranscode && this.currentSessionId === streamId) {
      void this.player?.resetStream(startTime)
    } else {
      console.warn('resetStream mismatch streamId', this.currentSessionId, streamId)
    }
  }

  /**
   * First sync happens after 20 seconds
   * subsequent syncs happen every 10 seconds
   */
  startPlayInterval(): void {
    if (this.playInterval) clearInterval(this.playInterval)
    let lastTick = Date.now()
    this.playInterval = setInterval(() => {
      // Update UI
      if (!this.player) return
      const currentTime = this.player.getCurrentTime()
      this.host.setCurrentTime(currentTime)

      const exactTimeElapsed = (Date.now() - lastTick) / 1000
      lastTick = Date.now()
      this.listeningTimeSinceSync += exactTimeElapsed
      const TimeToWaitBeforeSync = this.lastSyncTime > 0 ? 10 : 20
      if (this.listeningTimeSinceSync >= TimeToWaitBeforeSync) {
        this.sendProgressSync(currentTime)
      }
    }, 1000)
  }

  sendCloseSession(): Promise<unknown> {
    let syncData: SessionSyncData | null = null
    if (this.player) {
      const listeningTimeToAdd = Math.max(0, Math.floor(this.listeningTimeSinceSync))
      // When opening player and quickly closing dont save progress
      if (listeningTimeToAdd > 20) {
        syncData = {
          timeListened: listeningTimeToAdd,
          currentTime: this.getCurrentTime()
        }
      }
    }
    this.listeningTimeSinceSync = 0
    this.lastSyncTime = 0
    return this.postClose(this.currentSessionId, syncData)
  }

  private postClose(sessionId: string | null, syncData: SessionSyncData | null = null): Promise<unknown> {
    // No body (not `null`) when there is nothing to save, like axios with `data: null`.
    return api.post(`/api/session/${sessionId}/close`, syncData ?? undefined, { timeoutMs: 6000 }).catch((error: unknown) => {
      console.error('Failed to close session', error)
    })
  }

  sendProgressSync(currentTime: number): void {
    const diffSinceLastSync = Math.abs(this.lastSyncTime - currentTime)
    if (diffSinceLastSync < 1) return

    this.lastSyncTime = currentTime
    const listeningTimeToAdd = Math.max(0, Math.floor(this.listeningTimeSinceSync))
    const syncData: SessionSyncData = {
      timeListened: listeningTimeToAdd,
      currentTime
    }

    this.listeningTimeSinceSync = 0
    api
      .post(`/api/session/${this.currentSessionId}/sync`, syncData, { timeoutMs: 9000 })
      .then(() => {
        this.failedProgressSyncs = 0
      })
      .catch((error: unknown) => {
        console.error('Failed to update session progress', error)
        // After 4 failed sync attempts show an alert toast
        this.failedProgressSyncs++
        if (this.failedProgressSyncs >= 4) {
          this.host.showFailedProgressSyncs()
          this.failedProgressSyncs = 0
        }
      })
  }

  stopPlayInterval(): void {
    if (this.playInterval) clearInterval(this.playInterval)
    this.playInterval = null
  }

  playPause(): void {
    this.player?.playPause()
  }

  play(): void {
    this.player?.play()
  }

  pause(): void {
    this.player?.pause()
  }

  getCurrentTime(): number {
    return this.player ? this.player.getCurrentTime() : 0
  }

  getDuration(): number {
    return this.player ? this.player.getDuration() : 0
  }

  jumpBackward(): void {
    if (!this.player) return
    const currentTime = this.getCurrentTime()
    this.seek(Math.max(0, currentTime - this.jumpBackwardAmount))
  }

  jumpForward(): void {
    if (!this.player) return
    const currentTime = this.getCurrentTime()
    this.seek(Math.min(currentTime + this.jumpForwardAmount, this.getDuration()))
  }

  setVolume(volume: number): void {
    this.player?.setVolume(volume)
  }

  setPlaybackRate(playbackRate: number): void {
    this.initialPlaybackRate = playbackRate // Might be loaded from settings before player is started
    this.player?.setPlaybackRate(playbackRate)
  }

  seek(time: number, shouldSync = true): void {
    if (!this.player) return
    void this.player.seek(time, this.playerPlaying)
    this.host.setCurrentTime(time)

    // Update progress if paused
    if (!this.playerPlaying && shouldSync) {
      this.sendProgressSync(time)
    }
  }
}
