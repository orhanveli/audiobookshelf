import type { mediaProgresses } from '../db/schema'

export type MediaProgressRow = typeof mediaProgresses.$inferSelect

/** Legacy `MediaProgress.getOldMediaProgress`. */
export function mediaProgressToOldJSON(mp: MediaProgressRow) {
  return {
    id: mp.id,
    userId: mp.userId,
    libraryItemId: mp.extraData?.libraryItemId || null,
    episodeId: mp.mediaItemType === 'podcastEpisode' ? mp.mediaItemId : null,
    mediaItemId: mp.mediaItemId,
    mediaItemType: mp.mediaItemType,
    duration: mp.duration,
    progress: mp.extraData?.progress || 0,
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
