import { useQuery } from '@tanstack/react-query'
import { api, ApiError } from '@/lib/http'
import type { LibraryItem, PodcastEpisode } from './types/library-item'
import type { EpisodeDownloadsResponse, EpisodeSearchResult, ItunesPodcast, OpmlFeed, PodcastFeed, PodcastTitlesResponse, RecentEpisodesResponse } from './types/podcasts'

/** Task 11 query keys, under their own `podcasts` root. */
export const podcastKeys = {
  recentEpisodes: (libraryId: string, page: number) => ['podcasts', 'recent-episodes', libraryId, page] as const,
  podcastTitles: (libraryId: string) => ['podcasts', 'titles', libraryId] as const
}

const enc = encodeURIComponent

/** The server's text body (legacy `error.response.data`), or `''`. */
export const errorText = (error: unknown): string => (error instanceof ApiError && typeof error.data === 'string' ? error.data : '')

/** Legacy latest page `loadRecentEpisodes` (loaded on every mount). */
export function useRecentEpisodes(libraryId: string, page = 0) {
  return useQuery({
    queryKey: podcastKeys.recentEpisodes(libraryId, page),
    queryFn: () => api.get<RecentEpisodesResponse>(`/api/libraries/${enc(libraryId)}/recent-episodes`, { query: { limit: 50, page } }),
    staleTime: 0,
    gcTime: 0,
    retry: false
  })
}

/** Legacy search page `fetchExistentPodcastsInYourLibrary` (loaded on every mount). */
export function usePodcastTitles(libraryId: string) {
  return useQuery({
    queryKey: podcastKeys.podcastTitles(libraryId),
    queryFn: () => api.get<PodcastTitlesResponse>(`/api/libraries/${enc(libraryId)}/podcast-titles`),
    staleTime: 0,
    gcTime: 0,
    retry: false
  })
}

export const getEpisodeDownloads = (libraryId: string) => api.get<EpisodeDownloadsResponse>(`/api/libraries/${enc(libraryId)}/episode-downloads`)

/** Legacy builds the query with `URLSearchParams({ term, country })`. */
export const searchPodcasts = (term: string, country: string) => api.get<ItunesPodcast[]>(`/api/search/podcast?${new URLSearchParams({ term, country }).toString()}`)

export const getPodcastFeed = (rssFeed: string) => api.post<{ podcast: PodcastFeed }>('/api/podcasts/feed', { rssFeed })

export const parseOpml = (opmlText: string) => api.post<{ feeds?: OpmlFeed[] }>('/api/podcasts/opml/parse', { opmlText })

export const createPodcastsFromOpml = (payload: { feeds: string[]; folderId: string | null; libraryId: string; autoDownloadEpisodes: boolean }) => api.post('/api/podcasts/opml/create', payload)

export const createPodcast = (payload: unknown) => api.post<LibraryItem>('/api/podcasts', payload)

export const downloadEpisodes = (libraryItemId: string, episodes: unknown[]) => api.post(`/api/podcasts/${enc(libraryItemId)}/download-episodes`, episodes)

export const getEpisode = (libraryItemId: string, episodeId: string) => api.get<PodcastEpisode>(`/api/podcasts/${enc(libraryItemId)}/episode/${enc(episodeId)}`)

export const updateEpisode = (libraryItemId: string, episodeId: string, payload: Record<string, unknown>) => api.patch<LibraryItem>(`/api/podcasts/${enc(libraryItemId)}/episode/${enc(episodeId)}`, payload)

export const removeEpisode = (libraryItemId: string, episodeId: string, hard: boolean) => api.delete(`/api/podcasts/${enc(libraryItemId)}/episode/${enc(episodeId)}${hard ? '?hard=1' : ''}`)

export const searchEpisode = (libraryItemId: string, title: string) => api.get<{ episodes: EpisodeSearchResult[] }>(`/api/podcasts/${enc(libraryItemId)}/search-episode?title=${enc(title)}`)

export const updateEpisodeProgress = (libraryItemId: string, episodeId: string, payload: { isFinished: boolean }) => api.patch(`/api/me/progress/${enc(libraryItemId)}/${enc(episodeId)}`, payload)
