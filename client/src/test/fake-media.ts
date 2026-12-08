import { vi } from 'vitest'

interface MediaState {
  currentTime: number
  paused: boolean
  volume: number
  playbackRate: number
  buffered: [number, number][]
}

/**
 * Replaces the parts of jsdom's HTMLMediaElement that are not implemented (play, pause, load, canPlayType, a settable
 * currentTime) with an in-memory fake. Spies are restored by the global `vi.restoreAllMocks()` after each test.
 */
export function installFakeMedia(playable: string[] = ['audio/mpeg', 'audio/mp4', 'audio/flac']) {
  const states = new WeakMap<HTMLMediaElement, MediaState>()
  const state = (el: HTMLMediaElement) => {
    let s = states.get(el)
    if (!s) states.set(el, (s = { currentTime: 0, paused: true, volume: 1, playbackRate: 1, buffered: [] }))
    return s
  }
  const proto = HTMLMediaElement.prototype
  const play = vi.spyOn(proto, 'play').mockImplementation(function (this: HTMLMediaElement) {
    state(this).paused = false
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  const pause = vi.spyOn(proto, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    state(this).paused = true
    this.dispatchEvent(new Event('pause'))
  })
  const load = vi.spyOn(proto, 'load').mockImplementation(() => {})
  vi.spyOn(proto, 'canPlayType').mockImplementation((type: string) => (playable.includes(type) ? 'maybe' : ''))
  for (const key of ['currentTime', 'volume', 'playbackRate'] as const) {
    vi.spyOn(proto, key, 'get').mockImplementation(function (this: HTMLMediaElement) {
      return state(this)[key]
    })
    vi.spyOn(proto, key, 'set').mockImplementation(function (this: HTMLMediaElement, v: number) {
      state(this)[key] = v
    })
  }
  vi.spyOn(proto, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return state(this).paused
  })
  vi.spyOn(proto, 'buffered', 'get').mockImplementation(function (this: HTMLMediaElement) {
    const ranges = state(this).buffered
    return { length: ranges.length, start: (i: number) => ranges[i][0], end: (i: number) => ranges[i][1] } as TimeRanges
  })

  const audio = () => document.getElementById('audio-player') as HTMLAudioElement
  return {
    play,
    pause,
    load,
    audio,
    /** Fires a media event on the current `#audio-player`. */
    fire: (type: string) => audio().dispatchEvent(new Event(type)),
    setBuffered: (ranges: [number, number][]) => (state(audio()).buffered = ranges)
  }
}
