import { useQuery } from '@tanstack/react-query'
import { Constants } from '@/lib/constants'
import { api } from '@/lib/http'
import { canAccessLibrary } from '@/lib/permissions'
import { useLibraryStore } from '@/stores/library'
import { session, useSession } from '@/stores/session'
import { checkUpdateLibrarySortFilter } from '@/stores/user-settings'
import { qk } from './keys'
import { queryClient } from './query-client'
import type { FilterData, Library, LibraryWithFilterData } from './types/library'
import type { BookMetadata, LibraryItem, PodcastMetadata } from './types/library-item'

const FIVE_MINUTES = 5 * 60 * 1000

/** `GET /api/libraries`; legacy fell back to an empty list on error. */
async function fetchLibraries(): Promise<Library[]> {
  try {
    return (await api.get<{ libraries: Library[] }>('/api/libraries')).libraries
  } catch (error) {
    console.error('Failed', error)
    return []
  }
}

/** Legacy `libraries/load`: loaded once per 5 minutes (`lastLoad`), only with a user. */
export function useLibraries() {
  const hasUser = useSession((s) => !!s.user)
  return useQuery({ queryKey: qk.libraries(), queryFn: fetchLibraries, staleTime: FIVE_MINUTES, enabled: hasUser })
}

function fetchLibrary(id: string): Promise<LibraryWithFilterData> {
  return api.get<LibraryWithFilterData>(`/api/libraries/${id}`, { query: { include: 'filterdata' } })
}

/** Reads the library that `ensureLibrary` loaded (legacy kept it in the store until the next `libraries/fetch`); fetches only when not cached. */
export function useLibrary(id: string | null | undefined) {
  return useQuery({ queryKey: qk.library(id ?? ''), queryFn: () => fetchLibrary(id ?? ''), enabled: !!id, staleTime: Infinity })
}

/** Replaces or appends a library in the cached `qk.libraries()` list (legacy `libraries/addUpdate`); does nothing while the list is not loaded. */
export function addUpdateLibrary(library: Library): void {
  queryClient.setQueryData<Library[]>(qk.libraries(), (old) => {
    // Not cached yet: seeding a one-item list would look fresh to `useLibraries` and suppress the real fetch.
    if (!old) return old
    return old.some((l) => l.id === library.id) ? old.map((l) => (l.id === library.id ? library : l)) : [...old, library]
  })
}

/**
 * Legacy `libraries/fetch`: checks access, loads the library with filter data, keeps the user's sort/filter valid for
 * its media type and makes it the current library. Resolves `null` when not allowed or on error.
 */
export async function ensureLibrary(id: string): Promise<LibraryWithFilterData | null> {
  const user = session.getState().user
  if (!user) {
    console.error('libraries/fetch - User not set')
    return null
  }
  if (!canAccessLibrary(user, id)) {
    console.warn('Access not allowed to library')
    return null
  }
  try {
    const data = await queryClient.fetchQuery({ queryKey: qk.library(id), queryFn: () => fetchLibrary(id), staleTime: 0 })
    checkUpdateLibrarySortFilter(data.library.mediaType)
    addUpdateLibrary(data.library)
    useLibraryStore.getState().setCurrentLibraryId(id)
    return data
  } catch (error) {
    console.error('Failed', error)
    return null
  }
}

/** Legacy `getCurrentLibrary`: the current library from the loaded list. */
export function useCurrentLibrary(): Library | null {
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const { data } = useLibraries()
  return data?.find((l) => l.id === currentLibraryId) ?? null
}

function addSorted<T>(list: T[], value: T, compare: (a: T, b: T) => number): T[] {
  return [...list, value].sort(compare)
}

const byText = (a: string, b: string) => a.localeCompare(b)
const byName = (a: { name: string | null }, b: { name: string | null }) => (a.name || '').localeCompare(b.name || '')

/** Legacy `libraries/updateFilterDataWithItem` mutation, applied to `qk.library(libraryId)` when the item belongs to it. */
export function updateFilterDataWithItem(libraryId: string | null, item: LibraryItem | null | undefined): void {
  if (!item || !libraryId || item.libraryId !== libraryId) return
  queryClient.setQueryData<LibraryWithFilterData>(qk.library(libraryId), (old) => {
    if (!old?.filterdata) return old
    const fd: FilterData = { ...old.filterdata }
    // Book and podcast metadata share the filter fields legacy reads; the book-only ones are simply absent on podcasts.
    const metadata: Partial<BookMetadata & PodcastMetadata> = item.media.metadata
    const { authors = [], series = [], narrators = [], genres = [], publisher, publishedYear, language } = metadata

    for (const author of authors) {
      fd.authors = fd.authors.some((a) => a.id === author.id) ? fd.authors.map((a) => (a.id === author.id ? author : a)) : addSorted(fd.authors, author, byName)
    }
    for (const se of series) {
      const entry = { id: se.id, name: se.name }
      fd.series = fd.series.some((s) => s.id === se.id) ? fd.series.map((s) => (s.id === se.id ? entry : s)) : addSorted(fd.series, entry, byName)
    }
    for (const genre of genres) if (!fd.genres.includes(genre)) fd.genres = addSorted(fd.genres, genre, byText)
    for (const tag of item.media.tags ?? []) if (!fd.tags.includes(tag)) fd.tags = addSorted(fd.tags, tag, byText)
    for (const narrator of narrators) if (!fd.narrators.includes(narrator)) fd.narrators = addSorted(fd.narrators, narrator, byText)
    if (publisher && !fd.publishers.includes(publisher)) fd.publishers = addSorted(fd.publishers, publisher, byText)
    if (publishedYear && !isNaN(Number(publishedYear))) {
      const decade = (Math.floor(parseInt(publishedYear, 10) / 10) * 10).toString()
      if (!fd.publishedDecades.includes(decade)) fd.publishedDecades = addSorted(fd.publishedDecades, decade, (a, b) => Number(a) - Number(b))
    }
    if (language && !fd.languages.includes(language)) fd.languages = addSorted(fd.languages, language, byText)
    return { ...old, filterdata: fd }
  })
}

/** Legacy `libraries/getBookCoverAspectRatio`: 1.6 for the current library's standard covers, else 1. */
export function useBookCoverAspectRatio(): number {
  const coverAspectRatio = useCurrentLibrary()?.settings?.coverAspectRatio
  if (coverAspectRatio === undefined || isNaN(coverAspectRatio)) return 1
  return coverAspectRatio === Constants.BookCoverAspectRatio.STANDARD ? 1.6 : 1
}
