import type { RssPodcastEpisode } from '../../src/lib/podcast-feed'
import type { LibraryItemExpanded } from '../../src/services/library-items'

/** A podcast item at `/podcasts/Show` with the media fields the download reads; `media` overrides merge in. */
export function podcastItem(media: Record<string, unknown> = {}, path = '/podcasts/Show'): LibraryItemExpanded {
  return {
    id: 'item-1',
    libraryId: 'lib-1',
    path,
    media: { id: 'pod-1', title: 'Show', author: 'Host', explicit: true, genres: ['A', 'B'], language: 'en', itunesId: '123', podcastType: 'episodic', podcastEpisodes: [], ...media }
  } as unknown as LibraryItemExpanded
}

/** An RSS episode with every field the download reads; overrides merge in. */
export function rssEpisode(overrides: Partial<RssPodcastEpisode> = {}): RssPodcastEpisode {
  return {
    title: 'Episode 1',
    subtitle: 'Sub',
    description: 'Desc',
    descriptionPlain: 'Desc',
    pubDate: 'Tue, 01 Oct 2024 10:00:00 GMT',
    episodeType: 'full',
    season: '2',
    episode: '7',
    author: '',
    duration: '',
    durationSeconds: null,
    explicit: '',
    publishedAt: Date.parse('2024-10-01T10:00:00Z'),
    enclosure: { url: 'https://feed.test/ep1.mp3', type: 'audio/mpeg', length: '1000' },
    guid: 'guid-1',
    chaptersUrl: null,
    chaptersType: null,
    chapters: [],
    ...overrides
  }
}
