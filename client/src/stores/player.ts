import { create } from 'zustand'
import type { LibraryItem } from '@/api/types/library-item'

/** Legacy player queue item. */
export interface QueueItem {
  libraryItemId: string
  libraryId: string
  episodeId: string | null
  title: string
  subtitle: string
  caption: string
  duration: number | null
  coverPath: string | null
}

interface PlayerState {
  streamLibraryItem: LibraryItem | null
  streamEpisodeId: string | null
  playbackSessionId: string | null
  isPlaying: boolean
  queueItems: QueueItem[]
  /** localStorage `playerQueueAutoPlay` `'1'`/`'0'`; anything but `'0'` is on (legacy `initLocalStorage`). */
  queueAutoPlay: boolean
  isFullscreen: boolean
  isCasting: boolean
  chromecastInitialized: boolean
  setMediaPlaying: (p: { libraryItem: LibraryItem; episodeId: string | null; queueItems: QueueItem[] } | null) => void
  updateStreamLibraryItem: (item: LibraryItem | null) => void
  setPlaybackSessionId: (id: string | null) => void
  setIsPlaying: (playing: boolean) => void
  setQueueItems: (items: QueueItem[] | null) => void
  addItemToQueue: (q: QueueItem) => void
  removeItemFromQueue: (q: Pick<QueueItem, 'libraryItemId' | 'episodeId'>) => void
  setQueueAutoPlay: (autoPlay: boolean) => void
  setIsFullscreen: (v: boolean) => void
  setCasting: (v: boolean) => void
  setChromecastInitialized: (v: boolean) => void
}

/** Legacy queue matching: an item without an episode matches by library item, otherwise by both ids. */
function sameQueueItem(a: Pick<QueueItem, 'libraryItemId' | 'episodeId'>, b: Pick<QueueItem, 'libraryItemId' | 'episodeId'>): boolean {
  if (!a.episodeId) return a.libraryItemId === b.libraryItemId
  return a.libraryItemId === b.libraryItemId && a.episodeId === b.episodeId
}

export const usePlayerStore = create<PlayerState>()((set) => ({
  streamLibraryItem: null,
  streamEpisodeId: null,
  playbackSessionId: null,
  isPlaying: false,
  queueItems: [],
  queueAutoPlay: localStorage.getItem('playerQueueAutoPlay') !== '0',
  isFullscreen: false,
  isCasting: false,
  chromecastInitialized: false,
  setMediaPlaying: (p) => set(p ? { streamLibraryItem: p.libraryItem, streamEpisodeId: p.episodeId || null, queueItems: p.queueItems || [] } : { streamLibraryItem: null, streamEpisodeId: null, isPlaying: false, queueItems: [] }),
  updateStreamLibraryItem: (item) => {
    if (item) set({ streamLibraryItem: item })
  },
  setPlaybackSessionId: (id) => set({ playbackSessionId: id }),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setQueueItems: (items) => set({ queueItems: items || [] }),
  addItemToQueue: (q) => set((s) => (s.queueItems.some((i) => sameQueueItem(i, q)) ? {} : { queueItems: [...s.queueItems, q] })),
  removeItemFromQueue: (q) => set((s) => ({ queueItems: s.queueItems.filter((i) => !sameQueueItem(i, q)) })),
  setQueueAutoPlay: (autoPlay) => {
    localStorage.setItem('playerQueueAutoPlay', autoPlay ? '1' : '0')
    set({ queueAutoPlay: !!autoPlay })
  },
  setIsFullscreen: (v) => set({ isFullscreen: v }),
  setCasting: (v) => set({ isCasting: v }),
  setChromecastInitialized: (v) => set({ chromecastInitialized: v })
}))

type PlayerSnapshot = Pick<PlayerState, 'streamLibraryItem' | 'streamEpisodeId' | 'queueItems'>

/** Legacy `getIsMediaStreaming`. */
export function isMediaStreaming(s: PlayerSnapshot, itemId: string, episodeId?: string | null): boolean {
  if (!s.streamLibraryItem) return false
  if (!episodeId) return s.streamLibraryItem.id === itemId
  return s.streamLibraryItem.id === itemId && s.streamEpisodeId === episodeId
}

/** Legacy `getIsMediaQueued`. */
export function isMediaQueued(s: PlayerSnapshot, itemId: string, episodeId?: string | null): boolean {
  return s.queueItems.some((i) => (episodeId ? i.libraryItemId === itemId && i.episodeId === episodeId : i.libraryItemId === itemId))
}

/** Legacy `getIsStreamingFromDifferentLibrary`. */
export function isStreamingFromDifferentLibrary(s: PlayerSnapshot, currentLibraryId: string | null): boolean {
  if (!s.streamLibraryItem) return false
  return s.streamLibraryItem.libraryId !== currentLibraryId
}
