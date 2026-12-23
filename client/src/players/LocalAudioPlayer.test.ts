import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import AudioTrack from './AudioTrack'
import LocalAudioPlayer from './LocalAudioPlayer'
import { installFakeMedia } from '@/test/fake-media'

const hls = vi.hoisted(() => {
  const instances: { options: Record<string, unknown>; attachMedia: ReturnType<typeof vi.fn>; loadSource: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; handlers: Map<string, (...a: unknown[]) => void> }[] = []
  const state = { supported: false }
  class FakeHls {
    static Events = { MEDIA_ATTACHED: 'hlsMediaAttached', MANIFEST_PARSED: 'hlsManifestParsed', ERROR: 'hlsError', DESTROYING: 'hlsDestroying' }
    static ErrorDetails = { BUFFER_STALLED_ERROR: 'bufferStalledError', FRAG_LOAD_ERROR: 'fragLoadError' }
    static isSupported = () => state.supported
    options: Record<string, unknown>
    handlers = new Map<string, (...a: unknown[]) => void>()
    attachMedia = vi.fn()
    loadSource = vi.fn()
    destroy = vi.fn()
    constructor(options: Record<string, unknown>) {
      this.options = options
      instances.push(this)
    }
    on(event: string, handler: (...a: unknown[]) => void) {
      this.handlers.set(event, handler)
    }
  }
  return { FakeHls, instances, state }
})
vi.mock('hls.js', () => ({ default: hls.FakeHls }))

const item = { id: 'li1', mediaType: 'book', media: { metadata: { title: 'Book' } } } as unknown as LibraryItem
const tracks = (session = 'sess1') => [new AudioTrack({ index: 1, startOffset: 0, duration: 100, title: 't1', contentUrl: '/api/items/li1/file/1', mimeType: 'audio/mpeg' }, session, routerBasePath), new AudioTrack({ index: 2, startOffset: 100, duration: 100, title: 't2', contentUrl: '/api/items/li1/file/2', mimeType: 'audio/mpeg' }, session, routerBasePath)]
const trackSrc = (index: number) => `${window.location.origin}${routerBasePath}/public/session/sess1/track/${index}`

let media: ReturnType<typeof installFakeMedia>
beforeEach(() => {
  media = installFakeMedia()
  hls.state.supported = false
  hls.instances.length = 0
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('LocalAudioPlayer', () => {
  it('lists the playable mime types from canPlayType, in legacy order', () => {
    const player = new LocalAudioPlayer()
    expect(player.playableMimeTypes).toEqual(['audio/flac', 'audio/mpeg', 'audio/mp4'])
    expect(media.audio().style.display).toBe('none')
  })

  it('replaces an existing #audio-player element', () => {
    new LocalAudioPlayer()
    const first = media.audio()
    new LocalAudioPlayer()
    expect(first.isConnected).toBe(false)
    expect(document.querySelectorAll('#audio-player')).toHaveLength(1)
  })

  it('direct play advances to the next track on ended and emits finished after the last', () => {
    const player = new LocalAudioPlayer()
    const states: string[] = []
    const finished = vi.fn()
    player.on('stateChange', (s) => states.push(s))
    player.on('finished', finished)

    player.set(item, tracks(), false, 0, true)
    expect(media.audio().src).toBe(trackSrc(1))
    media.fire('loadedmetadata')
    expect(states).toEqual(['LOADED', 'PLAYING'])
    expect(media.audio().currentTime).toBe(0)

    media.fire('ended')
    expect(media.audio().src).toBe(trackSrc(2))
    expect(media.load).toHaveBeenCalledTimes(2)
    expect(player.getCurrentTime()).toBe(100)
    expect(finished).not.toHaveBeenCalled()

    media.fire('ended')
    expect(finished).toHaveBeenCalledTimes(1)
  })

  it('starts direct play on the track that holds the start time', () => {
    const player = new LocalAudioPlayer()
    player.set(item, tracks(), false, 130, false)
    expect(media.audio().src).toBe(trackSrc(2))
    media.fire('loadedmetadata')
    expect(media.audio().currentTime).toBe(30)
    expect(player.getCurrentTime()).toBe(130)
    expect(player.getDuration()).toBe(200)
  })

  it('seek across tracks swaps src; seek within the track sets currentTime', () => {
    const player = new LocalAudioPlayer()
    player.set(item, tracks(), false, 0, false)
    media.fire('loadedmetadata')

    player.seek(40, false)
    expect(media.audio().currentTime).toBe(40)
    expect(media.audio().src).toBe(trackSrc(1))

    player.seek(150, false)
    expect(media.audio().src).toBe(trackSrc(2))
    media.fire('loadedmetadata')
    expect(media.audio().currentTime).toBe(50)
    expect(player.getCurrentTime()).toBe(150)
    expect(media.play).not.toHaveBeenCalled()
  })

  it('keeps playing across a seek to another track while playing', () => {
    const player = new LocalAudioPlayer()
    player.set(item, tracks(), false, 0, true)
    media.fire('loadedmetadata')
    expect(media.play).toHaveBeenCalledTimes(1)
    player.seek(150, false)
    media.fire('loadedmetadata')
    expect(media.play).toHaveBeenCalledTimes(2)
  })

  it('emits timeupdate only while paused, and the buffered end on progress', () => {
    const player = new LocalAudioPlayer()
    const times: number[] = []
    const buffers: number[] = []
    player.on('timeupdate', (t) => times.push(t))
    player.on('buffertimeUpdate', (t) => buffers.push(t))
    player.set(item, tracks(), false, 0, false)
    media.audio().currentTime = 12
    media.fire('timeupdate')
    player.play()
    media.fire('timeupdate')
    expect(times).toEqual([12])

    media.setBuffered([
      [0, 20],
      [30, 60]
    ])
    media.fire('progress')
    expect(buffers).toEqual([20])
  })

  it('emits error from the media element', () => {
    const player = new LocalAudioPlayer()
    const onError = vi.fn()
    player.on('error', onError)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    media.fire('error')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('HLS without hls.js support uses the native src at the start time', () => {
    const player = new LocalAudioPlayer()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const hlsTracks = [new AudioTrack({ index: 0, startOffset: 0, duration: 200, title: 't', contentUrl: '/hls/sess1/output.m3u8', mimeType: 'application/vnd.apple.mpegurl' }, 'sess1', routerBasePath)]
    player.set(item, hlsTracks, true, 42, false)
    expect(media.audio().src).toBe(`${window.location.origin}${routerBasePath}/hls/sess1/output.m3u8`)
    expect(media.audio().currentTime).toBe(42)
  })

  it('HLS with hls.js uses the legacy start position and fragment retry policy', () => {
    hls.state.supported = true
    const player = new LocalAudioPlayer()
    const hlsTracks = [new AudioTrack({ index: 0, startOffset: 0, duration: 200, title: 't', contentUrl: '/hls/sess1/output.m3u8', mimeType: 'application/vnd.apple.mpegurl' }, 'sess1', routerBasePath)]
    player.set(item, hlsTracks, true, 42, false)

    const instance = hls.instances[0]
    expect(instance.options).toMatchObject({
      startPosition: 42,
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 10000,
          maxLoadTimeMs: 120000,
          timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
          errorRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
        }
      }
    })
    const errorRetry = (instance.options.fragLoadPolicy as { default: { errorRetry: { shouldRetry: (c: { maxNumRetry: number }, n: number, t: boolean, r: { code: number } | undefined, retry: boolean) => boolean } } }).default.errorRetry
    expect(errorRetry.shouldRetry({ maxNumRetry: 8 }, 3, false, { code: 404 }, false)).toBe(true)
    expect(errorRetry.shouldRetry({ maxNumRetry: 8 }, 8, false, { code: 404 }, false)).toBe(false)
    expect(errorRetry.shouldRetry({ maxNumRetry: 8 }, 1, false, { code: 500 }, true)).toBe(true)
    expect(errorRetry.shouldRetry({ maxNumRetry: 8 }, 1, false, { code: 500 }, false)).toBe(false)

    expect(instance.attachMedia).toHaveBeenCalledWith(media.audio())
    instance.handlers.get('hlsMediaAttached')!()
    expect(instance.loadSource).toHaveBeenCalledWith(`${routerBasePath}/hls/sess1/output.m3u8`)

    player.set(item, hlsTracks, true, 0, false)
    expect(instance.destroy).toHaveBeenCalled()
    expect(hls.instances[1].options.startPosition).toBe(-1)
  })

  it('sets volume and playback rate on the element; destroy removes it', () => {
    const player = new LocalAudioPlayer()
    player.setVolume(0.3)
    player.setPlaybackRate(1.5)
    expect(media.audio().volume).toBe(0.3)
    expect(media.audio().playbackRate).toBe(1.5)
    const el = media.audio()
    player.destroy()
    expect(el.isConnected).toBe(false)
  })

  it('destroyed while loading or before a stream reset: nothing plays afterwards', async () => {
    hls.state.supported = true
    const player = new LocalAudioPlayer()
    const hlsTracks = [new AudioTrack({ index: 0, startOffset: 0, duration: 200, title: 't', contentUrl: '/hls/sess1/output.m3u8', mimeType: 'application/vnd.apple.mpegurl' }, 'sess1', routerBasePath)]
    player.set(item, hlsTracks, true, 0, true)
    const el = media.audio()
    vi.useFakeTimers()
    const reset = player.resetStream(5)
    const created = hls.instances.length
    player.destroy()
    el.dispatchEvent(new Event('loadedmetadata'))
    await vi.advanceTimersByTimeAsync(1000)
    await reset
    vi.useRealTimers()
    expect(media.play).not.toHaveBeenCalled()
    expect(hls.instances).toHaveLength(created)
  })
})
