import type { PodcastEpisodeRow, PodcastRow } from '../db/schema'
import { getTitlePrefixAtEnd, sortingPrefixes } from '../lib/sorting'
import type { PodcastExpanded } from '../services/library-items'

// Legacy `models/Podcast.js` and `models/PodcastEpisode.js`. Key order is part of the contract with clients and the parity suite.

/** Legacy `PodcastEpisode.size`. */
export const podcastEpisodeSize = (episode: Pick<PodcastEpisodeRow, 'audioFile'>): number => episode.audioFile?.metadata.size || 0

/** Legacy `PodcastEpisode.duration`. */
export const podcastEpisodeDuration = (episode: Pick<PodcastEpisodeRow, 'audioFile'>): number => episode.audioFile?.duration || 0

/** Legacy `Podcast.size`. */
export const podcastSize = (podcast: Pick<PodcastExpanded, 'podcastEpisodes'>): number => (podcast.podcastEpisodes?.length ? podcast.podcastEpisodes.reduce((total, episode) => total + podcastEpisodeSize(episode), 0) : 0)

/** Legacy `PodcastEpisode.getAudioTrack(libraryItemId)`: the audio file with `startOffset`, `title`, `index` and `contentUrl` added (in that order). */
export function podcastEpisodeAudioTrack(episode: Pick<PodcastEpisodeRow, 'audioFile'>, libraryItemId: string) {
  const audioFile = episode.audioFile!
  return { ...structuredClone(audioFile), startOffset: 0, title: audioFile.metadata.filename, index: 1, contentUrl: `/api/items/${libraryItemId}/file/${audioFile.ino}` }
}

/** Legacy `PodcastEpisode.toOldJSON(libraryItemId)`. */
export function podcastEpisodeToOldJSON(episode: PodcastEpisodeRow, libraryItemId: string) {
  if (!libraryItemId) throw new Error('[PodcastEpisode] Cannot convert to old JSON because libraryItemId is not provided')
  const enclosure = episode.enclosureURL ? { url: episode.enclosureURL, type: episode.enclosureType, length: episode.enclosureSize !== null ? String(episode.enclosureSize) : null } : null
  return {
    libraryItemId,
    podcastId: episode.podcastId,
    id: episode.id,
    oldEpisodeId: episode.extraData?.oldEpisodeId || null,
    index: episode.index,
    season: episode.season,
    episode: episode.episode,
    episodeType: episode.episodeType,
    title: episode.title,
    subtitle: episode.subtitle,
    description: episode.description,
    enclosure,
    guid: episode.extraData?.guid || null,
    pubDate: episode.pubDate,
    chapters: structuredClone(episode.chapters),
    audioFile: structuredClone(episode.audioFile)!,
    publishedAt: episode.publishedAt?.valueOf() || null,
    addedAt: episode.createdAt.valueOf(),
    updatedAt: episode.updatedAt.valueOf()
  }
}

/** Legacy `PodcastEpisode.toOldJSONExpanded(libraryItemId)`. */
export function podcastEpisodeToOldJSONExpanded(episode: PodcastEpisodeRow, libraryItemId: string) {
  return {
    ...podcastEpisodeToOldJSON(episode, libraryItemId),
    audioTrack: podcastEpisodeAudioTrack(episode, libraryItemId),
    size: podcastEpisodeSize(episode),
    duration: podcastEpisodeDuration(episode)
  }
}

/** Legacy `Podcast.oldMetadataToJSON`: the old model kept metadata in a separate object. */
export function podcastOldMetadataToJSON(podcast: PodcastRow) {
  return {
    title: podcast.title,
    author: podcast.author,
    description: podcast.description,
    releaseDate: podcast.releaseDate,
    genres: [...(podcast.genres || [])],
    feedUrl: podcast.feedURL,
    imageUrl: podcast.imageURL,
    itunesPageUrl: podcast.itunesPageURL,
    itunesId: podcast.itunesId,
    itunesArtistId: podcast.itunesArtistId,
    explicit: podcast.explicit,
    language: podcast.language,
    type: podcast.podcastType
  }
}

/** Legacy `Podcast.oldMetadataToJSONExpanded`. */
const oldMetadataToJSONExpanded = (podcast: PodcastRow) => ({ ...podcastOldMetadataToJSON(podcast), titleIgnorePrefix: getTitlePrefixAtEnd(podcast.title, sortingPrefixes()) })

function requireLibraryItemId(libraryItemId: string) {
  if (!libraryItemId) throw new Error('[Podcast] Cannot convert to old JSON because libraryItemId is not provided')
}

/** Legacy `Podcast.toOldJSON(libraryItemId)`: the old model stored episodes with the podcast. */
export function podcastToOldJSON(podcast: PodcastExpanded, libraryItemId: string) {
  requireLibraryItemId(libraryItemId)
  return {
    id: podcast.id,
    libraryItemId,
    metadata: podcastOldMetadataToJSON(podcast),
    coverPath: podcast.coverPath,
    tags: [...(podcast.tags || [])],
    episodes: podcast.podcastEpisodes.map((episode) => podcastEpisodeToOldJSON(episode, libraryItemId)),
    autoDownloadEpisodes: podcast.autoDownloadEpisodes,
    autoDownloadSchedule: podcast.autoDownloadSchedule,
    lastEpisodeCheck: podcast.lastEpisodeCheck?.valueOf() || null,
    maxEpisodesToKeep: podcast.maxEpisodesToKeep,
    maxNewEpisodesToDownload: podcast.maxNewEpisodesToDownload
  }
}

/** Legacy `Podcast.toOldJSONMinified()`: list and shelf endpoints (minified metadata and expanded metadata are the same). */
export function podcastToOldJSONMinified(podcast: PodcastExpanded) {
  return {
    id: podcast.id,
    metadata: oldMetadataToJSONExpanded(podcast),
    coverPath: podcast.coverPath,
    tags: [...(podcast.tags || [])],
    numEpisodes: podcast.podcastEpisodes?.length || 0,
    autoDownloadEpisodes: podcast.autoDownloadEpisodes,
    autoDownloadSchedule: podcast.autoDownloadSchedule,
    lastEpisodeCheck: podcast.lastEpisodeCheck?.valueOf() || null,
    maxEpisodesToKeep: podcast.maxEpisodesToKeep,
    maxNewEpisodesToDownload: podcast.maxNewEpisodesToDownload,
    size: podcastSize(podcast)
  }
}

/** Legacy `Podcast.toOldJSONExpanded(libraryItemId)`: the minified JSON, then `libraryItemId` and the expanded episodes. */
export function podcastToOldJSONExpanded(podcast: PodcastExpanded, libraryItemId: string) {
  requireLibraryItemId(libraryItemId)
  return {
    ...podcastToOldJSONMinified(podcast),
    libraryItemId,
    episodes: podcast.podcastEpisodes.map((episode) => podcastEpisodeToOldJSONExpanded(episode, libraryItemId))
  }
}
