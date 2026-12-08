import type { mediaProgresses } from '../db/schema'

export type MediaProgressRow = typeof mediaProgresses.$inferSelect

/** Legacy `MediaProgress.getOldMediaProgress`. */
export function mediaProgressToOldJSON(mp: MediaProgressRow) {
  const extra = mp.extraData as { libraryItemId?: string; progress?: number } | null
  return {
    id: mp.id,
    userId: mp.userId,
    libraryItemId: extra?.libraryItemId || null,
    episodeId: mp.mediaItemType === 'podcastEpisode' ? mp.mediaItemId : null,
    mediaItemId: mp.mediaItemId,
    mediaItemType: mp.mediaItemType,
    duration: mp.duration,
    progress: extra?.progress || 0,
    currentTime: mp.currentTime,
    isFinished: !!mp.isFinished,
    hideFromContinueListening: !!mp.hideFromContinueListening,
    ebookLocation: mp.ebookLocation,
    ebookProgress: mp.ebookProgress,
    lastUpdate: mp.updatedAt.valueOf(),
    startedAt: mp.createdAt.valueOf(),
    finishedAt: mp.finishedAt?.valueOf() || null
  }
}
