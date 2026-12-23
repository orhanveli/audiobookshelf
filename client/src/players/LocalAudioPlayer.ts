import Hls, { type HlsConfig } from 'hls.js'
import type { LibraryItem } from '@/api/types/library-item'
import type AudioTrack from './AudioTrack'
import { PlayerEmitter } from './emitter'

const mimeTypes = [
  'audio/flac',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/aac',
  'audio/x-ms-wma',
  'audio/x-aiff',
  'audio/webm',
  // `audio/matroska` is the correct mimetype, but the server still uses `audio/x-matroska`
  // ref: https://www.iana.org/assignments/media-types/media-types.xhtml
  'audio/matroska',
  'audio/x-matroska'
]

/** Legacy `players/LocalAudioPlayer.js`: a hidden `<audio id="audio-player">`, direct play track by track or HLS. */
export default class LocalAudioPlayer extends PlayerEmitter {
  player: HTMLAudioElement | null = null
  libraryItem: LibraryItem | null = null
  audioTracks: AudioTrack[] = []
  currentTrackIndex = 0
  isHlsTranscode: boolean | null = null
  hlsInstance: Hls | null = null
  usingNativeplayer = false
  startTime = 0
  trackStartTime = 0
  playWhenReady = false
  defaultPlaybackRate = 1
  playableMimeTypes: string[] = []

  constructor() {
    super()
    this.initialize()
  }

  get currentTrack(): Partial<AudioTrack> {
    return this.audioTracks[this.currentTrackIndex] || {}
  }

  initialize(): void {
    document.getElementById('audio-player')?.remove()
    const audioEl = document.createElement('audio')
    audioEl.id = 'audio-player'
    audioEl.style.display = 'none'
    document.body.appendChild(audioEl)
    this.player = audioEl

    audioEl.addEventListener('play', () => this.emit('stateChange', 'PLAYING'))
    audioEl.addEventListener('pause', () => this.emit('stateChange', 'PAUSED'))
    audioEl.addEventListener('progress', () => this.emit('buffertimeUpdate', this.getLastBufferedTime()))
    audioEl.addEventListener('ended', () => this.evtEnded())
    audioEl.addEventListener('error', (error) => {
      console.error('Player error', error)
      this.emit('error', error)
    })
    audioEl.addEventListener('loadedmetadata', () => this.evtLoadedMetadata())
    audioEl.addEventListener('timeupdate', () => {
      if (audioEl.paused) this.emit('timeupdate', this.getCurrentTime())
    })

    for (const mt of mimeTypes) {
      if (audioEl.canPlayType(mt)) this.playableMimeTypes.push(mt)
    }
  }

  evtEnded(): void {
    if (this.currentTrackIndex < this.audioTracks.length - 1) {
      console.log(`[LocalPlayer] Track ended - loading next track ${this.currentTrackIndex + 1}`)
      // Has next track
      this.currentTrackIndex++
      this.startTime = this.currentTrack.startOffset ?? 0
      this.loadCurrentTrack()
    } else {
      console.log(`[LocalPlayer] Ended`)
      this.emit('finished')
    }
  }

  evtLoadedMetadata(): void {
    if (!this.player) return // destroyed while loading
    if (!this.isHlsTranscode) {
      this.player.currentTime = this.trackStartTime
    }

    this.emit('stateChange', 'LOADED')

    if (this.playWhenReady) {
      this.playWhenReady = false
      this.play()
    }
  }

  destroy(): void {
    this.destroyHlsInstance()
    this.pause()
    this.player?.remove()
    // An element out of the document can still load and play.
    this.player = null
  }

  set(libraryItem: LibraryItem | null, tracks: AudioTrack[], isHlsTranscode: boolean, startTime: number, playWhenReady = false): void {
    this.libraryItem = libraryItem
    this.audioTracks = tracks
    this.isHlsTranscode = isHlsTranscode
    this.playWhenReady = playWhenReady
    this.startTime = startTime

    if (this.hlsInstance) {
      this.destroyHlsInstance()
    }

    if (this.isHlsTranscode) {
      this.setHlsStream()
    } else {
      this.setDirectPlay()
    }
  }

  setHlsStream(): void {
    this.trackStartTime = 0
    this.currentTrackIndex = 0
    const player = this.player!

    // iOS does not support Media Elements but allows for HLS in the native audio player
    if (!Hls.isSupported()) {
      console.warn('HLS is not supported - fallback to using audio element')
      this.usingNativeplayer = true
      player.src = this.currentTrack.relativeContentUrl ?? ''
      player.currentTime = this.startTime
      return
    }

    const hlsOptions: Partial<HlsConfig> = {
      startPosition: this.startTime || -1,
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 10000,
          maxLoadTimeMs: 120000,
          timeoutRetry: {
            maxNumRetry: 4,
            retryDelayMs: 0,
            maxRetryDelayMs: 0
          },
          errorRetry: {
            maxNumRetry: 8,
            retryDelayMs: 1000,
            maxRetryDelayMs: 8000,
            shouldRetry: (retryConfig, retryCount, _isTimeout, httpStatus, retry) => {
              if (httpStatus?.code === 404 && retryConfig && retryConfig.maxNumRetry > retryCount) {
                console.log(`[HLS] Server 404 for fragment retry ${retryCount} of ${retryConfig.maxNumRetry}`)
                return true
              }
              return retry
            }
          }
        }
      }
    }
    const hls = new Hls(hlsOptions)
    this.hlsInstance = hls

    hls.attachMedia(player)
    hls.on(Hls.Events.MEDIA_ATTACHED, () => {
      hls.loadSource(this.currentTrack.relativeContentUrl ?? '')

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        console.log('[HLS] Manifest Parsed')
      })

      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
          console.error('[HLS] BUFFER STALLED ERROR')
        } else if (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR) {
          // Only show error if the fragment is not being retried (5 = NetworkErrorAction.RetryRequest)
          if (data.errorAction?.action !== 5) {
            console.error('[HLS] FRAG LOAD ERROR', data)
          }
        } else {
          console.error('[HLS] Error', data.type, data.details, data)
        }
      })
      hls.on(Hls.Events.DESTROYING, () => {
        console.log('[HLS] Destroying HLS Instance')
      })
    })
  }

  setDirectPlay(): void {
    // Set initial track and track time offset
    const trackIndex = this.audioTracks.findIndex((t) => this.startTime >= t.startOffset && this.startTime < t.startOffset + t.duration)
    this.currentTrackIndex = trackIndex >= 0 ? trackIndex : 0

    this.loadCurrentTrack()
  }

  loadCurrentTrack(): void {
    if (!this.player) return
    // When direct play track is loaded current time needs to be set
    this.trackStartTime = Math.max(0, this.startTime - (this.currentTrack.startOffset || 0))
    this.player.src = this.currentTrack.relativeContentUrl ?? ''
    console.log(`[LocalPlayer] Loading track src ${this.currentTrack.relativeContentUrl}`)
    this.player.load()
  }

  destroyHlsInstance(): void {
    if (!this.hlsInstance) return
    this.hlsInstance.destroy()
    this.hlsInstance = null
  }

  async resetStream(startTime: number): Promise<void> {
    this.destroyHlsInstance()
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if (!this.player) return // destroyed meanwhile
    this.set(this.libraryItem, this.audioTracks, !!this.isHlsTranscode, startTime, true)
  }

  playPause(): void {
    if (!this.player) return
    if (this.player.paused) this.play()
    else this.pause()
  }

  play(): void {
    this.playWhenReady = true
    // Legacy ignored the play() promise; a rejected autoplay would only reach the console as unhandled.
    if (this.player) this.player.play()?.catch((error: unknown) => console.error('Failed to play', error))
  }

  pause(): void {
    this.playWhenReady = false
    if (this.player) this.player.pause()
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
    if (!this.player) return
    this.defaultPlaybackRate = playbackRate
    this.player.playbackRate = playbackRate
  }

  seek(time: number, playWhenReady: boolean): void {
    if (!this.player) return

    this.playWhenReady = playWhenReady

    const startOffset = this.currentTrack.startOffset || 0
    if (this.isHlsTranscode) {
      // Seeking HLS stream
      this.player.currentTime = Math.max(0, time - startOffset)
    } else {
      // Seeking Direct play
      if (time < startOffset || time > startOffset + (this.currentTrack.duration ?? 0)) {
        // Change Track
        const trackIndex = this.audioTracks.findIndex((t) => time >= t.startOffset && time < t.startOffset + t.duration)
        if (trackIndex >= 0) {
          this.startTime = time
          this.currentTrackIndex = trackIndex

          if (!this.player.paused) {
            // audio player playing so play when track loads
            this.playWhenReady = true
          }
          this.loadCurrentTrack()
        }
      } else {
        this.player.currentTime = Math.max(0, time - startOffset)
      }
    }
  }

  setVolume(volume: number): void {
    if (!this.player) return
    this.player.volume = volume
  }

  // Utils
  isValidDuration(duration: number): boolean {
    return !!duration && !isNaN(duration) && duration !== Number.POSITIVE_INFINITY && duration !== Number.NEGATIVE_INFINITY
  }

  getBufferedRanges(): { start: number; end: number }[] {
    if (!this.player) return []
    const ranges: { start: number; end: number }[] = []
    const seekable = this.player.buffered
    if (!seekable) return ranges

    for (let i = 0, length = seekable.length; i < length; i++) {
      let start = seekable.start(i)
      const end = seekable.end(i)
      if (!this.isValidDuration(start)) {
        start = 0
      }
      if (!this.isValidDuration(end)) {
        continue
      }
      ranges.push({ start, end })
    }
    return ranges
  }

  getLastBufferedTime(): number {
    const bufferedRanges = this.getBufferedRanges()
    if (!bufferedRanges.length) return 0
    const currentTime = this.player?.currentTime ?? 0

    const buff = bufferedRanges.find((b) => b.start < currentTime && b.end > currentTime)
    if (buff) return buff.end

    return bufferedRanges[bufferedRanges.length - 1].end
  }
}
