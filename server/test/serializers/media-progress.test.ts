import { describe, expect, test } from 'bun:test'
import { mediaProgresses } from '../../src/db/schema'
import { mediaProgressToOldJSON } from '../../src/serializers/media-progress'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// Key list copied from legacy models/MediaProgress.js getOldMediaProgress.
const KEYS = ['id', 'userId', 'libraryItemId', 'episodeId', 'mediaItemId', 'mediaItemType', 'duration', 'progress', 'currentTime', 'isFinished', 'hideFromContinueListening', 'ebookLocation', 'ebookProgress', 'lastUpdate', 'startedAt', 'finishedAt']

describe('mediaProgressToOldJSON (legacy MediaProgress.getOldMediaProgress)', () => {
  test('key order and values for the fixture rows', async () => {
    const { deps } = await makeApp()
    const rows = await deps.db.select().from(mediaProgresses)
    const episode = rows.find((r) => r.mediaItemType === 'podcastEpisode')!
    const json = mediaProgressToOldJSON(episode)
    expect(Object.keys(json)).toEqual(KEYS)
    expect(json).toEqual({
      id: episode.id,
      userId: episode.userId,
      libraryItemId: (episode.extraData as { libraryItemId: string }).libraryItemId,
      episodeId: episode.mediaItemId,
      mediaItemId: episode.mediaItemId,
      mediaItemType: 'podcastEpisode',
      duration: episode.duration,
      progress: 1,
      currentTime: episode.currentTime,
      isFinished: true,
      hideFromContinueListening: false,
      ebookLocation: null,
      ebookProgress: 0,
      lastUpdate: episode.updatedAt.valueOf(),
      startedAt: episode.createdAt.valueOf(),
      finishedAt: episode.finishedAt!.valueOf()
    })
    const book = mediaProgressToOldJSON(rows.find((r) => r.mediaItemType === 'book' && !r.isFinished)!)
    expect([book.episodeId, book.isFinished, book.hideFromContinueListening, book.finishedAt]).toEqual([null, false, true, null])
  })

  test('no extraData: libraryItemId null, progress 0', async () => {
    const { deps } = await makeApp()
    const row = (await deps.db.select().from(mediaProgresses))[0]!
    const json = mediaProgressToOldJSON({ ...row, extraData: null })
    expect([json.libraryItemId, json.progress]).toEqual([null, 0])
  })
})
