import type { PodcastEpisode, PodcastLibraryItem } from '@/api/types/library-item'
import type { PodcastFeedEpisode } from '@/api/types/misc'

/** Test data for the Task 11 podcast tests. */
export function makeEpisode(id: string, overrides: Partial<PodcastEpisode> = {}): PodcastEpisode {
  return {
    libraryItemId: 'li1',
    podcastId: 'pod1',
    id,
    index: null,
    season: '',
    episode: '',
    episodeType: 'full',
    title: `Episode ${id}`,
    subtitle: '',
    description: '',
    enclosure: null,
    guid: null,
    pubDate: '',
    chapters: [],
    audioFile: null,
    publishedAt: null,
    addedAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

export function makePodcastItem(episodes: PodcastEpisode[] = [], metadata: Partial<PodcastLibraryItem['media']['metadata']> = {}): PodcastLibraryItem {
  return {
    id: 'li1',
    ino: '1',
    libraryId: 'lib1',
    folderId: 'f1',
    path: '/podcasts/Show',
    relPath: 'Show',
    isFile: false,
    mtimeMs: 0,
    ctimeMs: 0,
    birthtimeMs: 0,
    addedAt: 0,
    updatedAt: 0,
    isMissing: false,
    isInvalid: false,
    mediaType: 'podcast',
    media: {
      id: 'pod1',
      libraryItemId: 'li1',
      coverPath: null,
      tags: [],
      metadata: { title: 'The Show', author: 'Host', description: null, releaseDate: null, genres: [], feedUrl: 'https://example.com/feed.xml', imageUrl: null, itunesPageUrl: null, itunesId: null, itunesArtistId: null, explicit: false, language: null, type: 'episodic', ...metadata },
      episodes,
      autoDownloadEpisodes: false,
      autoDownloadSchedule: null,
      lastEpisodeCheck: 0,
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 3
    }
  }
}

export function makeFeedEpisode(url: string, overrides: Partial<PodcastFeedEpisode> = {}): PodcastFeedEpisode {
  return { title: `Feed ${url}`, subtitle: '', description: '', episodeType: 'full', season: '', episode: '', author: '', duration: '', durationSeconds: null, explicit: '', enclosure: { url }, publishedAt: 0, ...overrides }
}
