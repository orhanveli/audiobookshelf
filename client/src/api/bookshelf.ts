import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import { encode } from '@/lib/encode'
import { api } from '@/lib/http'
import type { UserSettings } from '@/stores/user-settings'
import { qk } from './keys'
import { queryClient } from './query-client'
import type { BookshelfEntity, EntitiesPage, LibraryNarrator, LibraryStats, PersonalizedShelf, SeriesWithProgress } from './types/bookshelf'
import type { LibrarySearchResults } from './types/library'
import type { LibraryItem } from './types/library-item'

/** Keys of the bookshelf area (`qk.libraryEntities` / `qk.personalized` are shared). */
export const bookshelfKeys = {
  series: (libraryId: string, seriesId: string) => ['bookshelf', 'series', libraryId, seriesId] as const,
  search: (libraryId: string, q: string) => ['bookshelf', 'search', libraryId, q] as const,
  narrators: (libraryId: string) => ['bookshelf', 'narrators', libraryId] as const,
  itemCount: (libraryId: string) => ['bookshelf', 'itemCount', libraryId] as const,
  stats: (libraryId: string) => ['bookshelf', 'stats', libraryId] as const
}

/** Legacy `LazyBookshelf` `buildSearchParams`: the filter/sort part of a bookshelf page request. */
export function buildBookshelfQuery(entity: BookshelfEntity, settings: UserSettings, opts: { seriesId?: string; isPodcast: boolean }): string {
  if (entity === 'search' || entity === 'collections') return ''

  const searchParams = new URLSearchParams()
  if (entity === 'series') {
    searchParams.set('sort', settings.seriesSortBy)
    searchParams.set('desc', settings.seriesSortDesc ? '1' : '0')
    searchParams.set('filter', settings.seriesFilterBy)
  } else if (entity === 'series-books') {
    searchParams.set('filter', `series.${encode(opts.seriesId ?? '')}`)
    if (settings.collapseBookSeries) searchParams.set('collapseseries', '1')
  } else if (entity === 'authors') {
    searchParams.set('sort', settings.authorSortBy)
    searchParams.set('desc', settings.authorSortDesc ? '1' : '0')
  } else {
    // `items`, and `playlists` like legacy (its `else` branch)
    if (settings.filterBy && settings.filterBy !== 'all') searchParams.set('filter', settings.filterBy)
    if (settings.orderBy) {
      searchParams.set('sort', settings.orderBy)
      searchParams.set('desc', settings.orderDesc ? '1' : '0')
    }
    if (settings.collapseSeries && !opts.isPodcast) searchParams.set('collapseseries', '1')
  }
  return searchParams.toString()
}

/**
 * One bookshelf page, cached per `{ query, page, limit }` so the same page is never requested twice. Legacy logged a
 * failed page and showed nothing for it: resolves `null`.
 */
export function fetchBookshelfPage(libraryId: string, entity: BookshelfEntity, query: string, page: number, limit: number): Promise<EntitiesPage | null> {
  const entityPath = entity === 'series-books' ? 'items' : entity
  const sfQueryString = query ? query + '&' : ''
  return queryClient
    .fetchQuery({
      queryKey: qk.libraryEntities(libraryId, entity, { query, page, limit }),
      queryFn: () => api.get<EntitiesPage>(`/api/libraries/${libraryId}/${entityPath}?${sfQueryString}limit=${limit}&page=${page}&minified=1&include=rssfeed,numEpisodesIncomplete,share`),
      staleTime: Infinity
    })
    .catch((error: unknown) => {
      console.error('failed to fetch items', error)
      return null
    })
}

/** Drops every cached page of a bookshelf, so the next load asks the server again (legacy reset / remount). */
export function clearBookshelfPages(libraryId: string, entity: BookshelfEntity): void {
  queryClient.removeQueries({ queryKey: ['libraries', libraryId, 'entities', entity] })
}

/** Legacy `$eventBus` `bookshelf-total-entities`: the bookshelf's total, shown by the toolbar. */
export const useBookshelfTotal = create<{ total: number }>()(() => ({ total: 0 }))

/** Legacy `$eventBus` `searching-author-<id>`: authors being quick-matched (card spinner). */
export const useAuthorsMatching = create<{ ids: string[] }>()(() => ({ ids: [] }))

export function setAuthorMatching(id: string, matching: boolean): void {
  useAuthorsMatching.setState((s) => ({ ids: matching ? [...s.ids.filter((x) => x !== id), id] : s.ids.filter((x) => x !== id) }))
}

/** Legacy author quick match payload: ASIN when known else the name; the region of an `audible.<region>` provider. */
export function authorMatchPayload(author: { asin?: string | null; name: string }, libraryProvider: string): { asin?: string; q?: string; region: string } {
  const payload: { asin?: string; q?: string; region: string } = author.asin ? { asin: author.asin, region: 'us' } : { q: author.name, region: 'us' }
  if (libraryProvider.startsWith('audible.')) payload.region = libraryProvider.split('.').pop() || 'us'
  return payload
}

/** Legacy `libraries/requestLibraryScan`. */
export function requestLibraryScan(libraryId: string, force = false): Promise<unknown> {
  return api.post(`/api/libraries/${libraryId}/scan?force=${force ? 1 : 0}`)
}

/** How many items of the library the user can see. */
export function useLibraryItemCount(libraryId: string, enabled: boolean) {
  return useQuery({
    queryKey: bookshelfKeys.itemCount(libraryId),
    queryFn: () => api.get<EntitiesPage>(`/api/libraries/${libraryId}/items?limit=1&minified=1`).then((page) => page.total),
    enabled
  })
}

/** Legacy `BookShelfCategorized.fetchCategories`: the home shelves; the limit follows the window width (wide screens show more). */
export function usePersonalizedShelves(libraryId: string | null, enabled = true) {
  return useQuery({
    queryKey: qk.personalized(libraryId ?? ''),
    queryFn: async (): Promise<PersonalizedShelf[]> => {
      const viewportWidth = window.innerWidth
      let limit: number | undefined
      if (viewportWidth >= 3240) limit = 15
      else if (viewportWidth >= 2880 && viewportWidth < 3240) limit = 12
      const limitQuery = limit ? `&limit=${limit}` : ''
      const categories = await api.get<PersonalizedShelf[]>(`/api/libraries/${libraryId}/personalized?include=rssfeed,numEpisodesIncomplete,share${limitQuery}`).catch((error: unknown) => {
        console.error('Failed to fetch categories', error)
        return [] as PersonalizedShelf[]
      })
      let totalEntityCount = 0
      for (const shelf of categories) {
        shelf.shelfStartIndex = totalEntityCount
        totalEntityCount += shelf.entities.length
      }
      return categories
    },
    enabled: !!libraryId && enabled,
    // Legacy fetched on every mount.
    staleTime: 0,
    gcTime: 0
  })
}

export type SearchResultsBySection = {
  podcasts: NonNullable<LibrarySearchResults['podcast']>
  episodes: NonNullable<LibrarySearchResults['episodes']>
  books: NonNullable<LibrarySearchResults['book']>
  authors: NonNullable<LibrarySearchResults['authors']>
  series: NonNullable<LibrarySearchResults['series']>
  tags: { name: string; books?: LibraryItem[] }[]
  narrators: NonNullable<LibrarySearchResults['narrators']>
}

/** Legacy `pages/library/_library/search.vue`: `GET /search?q=`; a failure shows no results. */
export function useLibrarySearch(libraryId: string, q: string) {
  return useQuery({
    queryKey: bookshelfKeys.search(libraryId, q),
    // Legacy kept the old results on screen until the new query answered
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<SearchResultsBySection> => {
      const results = await api.get<LibrarySearchResults>(`/api/libraries/${libraryId}/search?q=${encodeURIComponent(q)}`).catch((error: unknown) => {
        console.error('Failed to search library', error)
        return null
      })
      return {
        podcasts: results?.podcast || [],
        episodes: results?.episodes || [],
        books: results?.book || [],
        authors: results?.authors || [],
        series: results?.series || [],
        tags: results?.tags || [],
        narrators: results?.narrators || []
      }
    },
    staleTime: 0,
    gcTime: 0
  })
}

/** `GET /api/libraries/:id/narrators`; legacy showed an empty table on error. */
export function useLibraryNarrators(libraryId: string) {
  return useQuery({
    queryKey: bookshelfKeys.narrators(libraryId),
    queryFn: () =>
      api
        .get<{ narrators: LibraryNarrator[] }>(`/api/libraries/${libraryId}/narrators`)
        .then((response) => response.narrators)
        .catch((error: unknown) => {
          console.error('Failed to load narrators', error)
          return [] as LibraryNarrator[]
        }),
    staleTime: 0,
    gcTime: 0
  })
}

/** `GET /api/libraries/:id/stats`. */
export function useLibraryStats(libraryId: string | null) {
  return useQuery({
    queryKey: bookshelfKeys.stats(libraryId ?? ''),
    queryFn: () => api.get<LibraryStats>(`/api/libraries/${libraryId}/stats`),
    enabled: !!libraryId,
    staleTime: 0,
    gcTime: 0
  })
}

/** `GET /api/libraries/:id/series/:seriesId?include=progress,rssfeed`, as the series page loads it; `null` when not found. */
export function fetchSeries(libraryId: string, seriesId: string): Promise<SeriesWithProgress | null> {
  return queryClient.fetchQuery({ queryKey: bookshelfKeys.series(libraryId, seriesId), queryFn: () => api.get<SeriesWithProgress>(`/api/libraries/${libraryId}/series/${seriesId}?include=progress,rssfeed`), staleTime: 0 }).catch((error: unknown) => {
    console.error('Failed', error)
    return null
  })
}

/** The series the page loaded; socket `series_updated` and the toolbar write it. */
export function useSeries(libraryId: string, seriesId: string) {
  return useQuery({ queryKey: bookshelfKeys.series(libraryId, seriesId), queryFn: () => fetchSeries(libraryId, seriesId), staleTime: Infinity })
}

export function setSeries(libraryId: string, seriesId: string, update: (s: SeriesWithProgress) => SeriesWithProgress): void {
  queryClient.setQueryData<SeriesWithProgress | null>(bookshelfKeys.series(libraryId, seriesId), (old) => (old ? update(old) : old))
}
