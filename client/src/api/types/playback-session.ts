/** Legacy `PlaybackSession.toJSONForClient()`. */
export interface PlaybackSession {
  id: string
  userId: string
  libraryId: string
  libraryItemId: string
  bookId: string | null
  episodeId: string | null
  mediaType: 'book' | 'podcast'
  mediaMetadata: Record<string, unknown> | null
  chapters: { id: number; start: number; end: number; title: string }[]
  displayTitle: string
  displayAuthor: string
  coverPath: string | null
  duration: number
  playMethod: number
  mediaPlayer: string
  deviceInfo: Record<string, unknown> | null
  serverVersion: string
  date: string
  dayOfWeek: string
  timeListening: number
  startTime: number
  currentTime: number
  startedAt: number
  updatedAt: number
  audioTracks?: Record<string, unknown>[]
  libraryItem?: unknown
}
