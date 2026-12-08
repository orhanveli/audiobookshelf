import { logger } from '../../lib/logger'

// Legacy `utils/queries/libraryFilters.js`: only `decode` and the filter-string split of `getFilteredLibraryItems` (A1.1);
// A1.2 adds the filter data and the stats.

/** Legacy `libraryFilters.decode`: filter values travel as `encodeURIComponent(base64(value))`. Null (and a warning) when the percent-encoding is malformed. */
export function decode(text: string): string | null {
  try {
    return Buffer.from(decodeURIComponent(text), 'base64').toString()
  } catch (error) {
    logger.warn(`[libraryFilters] Failed to decode filter value "${text}": ${(error as Error).message}`)
    return null
  }
}

const SEARCH_GROUPS = ['genres', 'tags', 'series', 'authors', 'progress', 'narrators', 'publishers', 'publishedDecades', 'missing', 'languages', 'tracks', 'ebooks']

/** The group and decoded value legacy's `getFilteredLibraryItems` takes from `filterBy`; a filter that is no search group (`issues`, `explicit`, ...) is its own group. */
export function parseFilterBy(filterBy: string | null | undefined): { filterGroup: string | null; filterValue: string | null } {
  if (!filterBy) return { filterGroup: null, filterValue: null }
  const group = SEARCH_GROUPS.find((g) => filterBy.startsWith(`${g}.`))
  return { filterGroup: group || filterBy, filterValue: group ? decode(filterBy.replace(`${group}.`, '')) : null }
}
