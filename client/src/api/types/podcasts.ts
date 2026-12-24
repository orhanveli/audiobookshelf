import type { PodcastEpisode, PodcastMedia } from './library-item'
import type { PodcastEpisodeDownload, PodcastFeedEpisode } from './misc'

/** `GET /api/libraries/:id/recent-episodes` episode: the expanded episode with its podcast and library id. */
export interface RecentEpisode extends PodcastEpisode {
  podcast: PodcastMedia
  libraryId: string
}

export interface RecentEpisodesResponse {
  episodes: RecentEpisode[]
  limit: number | string
  page: number | string
}

/** `GET /api/search/podcast` result (legacy server `iTunes.cleanPodcast`); the search page adds the two library flags. */
export interface ItunesPodcast {
  id: number
  artistId: number | null
  title: string
  artistName: string
  description: string
  descriptionPlain: string
  releaseDate: string
  genres: string[]
  cover: string | null
  trackCount: number
  feedUrl: string | null
  pageUrl: string
  explicit: boolean
  language?: string
  type?: string
  alreadyInLibrary?: boolean
  existentId?: string
}

/** `GET /api/libraries/:id/podcast-titles`. */
export interface PodcastTitlesResponse {
  podcasts: { title: string; itunesId: string | null; libraryItemId: string }[]
}

/** Legacy server `podcastUtils.extractPodcastMetadata` (with `feedUrl` set to the requested URL). */
export interface PodcastFeedMetadata {
  image: string | null
  categories: string[]
  feedUrl: string | null
  description: string | null
  descriptionPlain: string | null
  type: string | null
  title?: string
  language?: string
  explicit?: string
  author?: string
  pubDate?: string
  link?: string
}

/** `POST /api/podcasts/feed` `podcast`. */
export interface PodcastFeed {
  metadata: PodcastFeedMetadata
  episodes: PodcastFeedEpisode[]
}

/** `POST /api/podcasts/opml/parse` `feeds[]`. */
export interface OpmlFeed {
  title?: string
  feedUrl: string
}

/** `GET /api/libraries/:id/episode-downloads`. */
export interface EpisodeDownloadsResponse {
  currentDownload?: PodcastEpisodeDownload | null
  queue: PodcastEpisodeDownload[]
}

/** `GET /api/podcasts/:id/search-episode` `episodes[]`. */
export interface EpisodeSearchResult {
  episode: PodcastFeedEpisode
  levenshtein: number
}
