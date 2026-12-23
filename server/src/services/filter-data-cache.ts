import { and, eq, or, sql } from 'drizzle-orm'
import type { Db } from '../db'
import { authors, libraryItems, series } from '../db/schema'

/** One library's filter menu data, as legacy `libraryFilters.getFilterData` (`utils/queries/libraryFilters.js:451+`) caches it, keys in that order. */
export interface LibraryFilterData {
  authors: Array<{ id: string; name: string }>
  genres: string[]
  tags: string[]
  series: Array<{ id: string; name: string }>
  narrators: string[]
  languages: string[]
  publishers: string[]
  publishedDecades: string[]
  bookCount: number
  authorCount: number
  seriesCount: number
  podcastCount: number
  numIssues: number
  /** `Date.now()` when loaded; legacy keeps an entry for 30 minutes. */
  loadedAt: number
}

/**
 * Legacy `Database.libraryFilterData` and its mutators (`Database.js:23, 476-588, 653-668`), same names and semantics: the
 * tag and genre mutators touch every loaded library, the others one; a library that is not loaded is left alone. The lookups
 * (`Database.js:598-647`) read the loaded entry, else the DB as legacy's models do.
 */
export class FilterDataCache {
  private readonly db: Db
  private readonly data = new Map<string, LibraryFilterData>()

  constructor({ db }: { db: Db }) {
    this.db = db
  }

  get(libraryId: string): LibraryFilterData | undefined {
    return this.data.get(libraryId)
  }

  set(libraryId: string, data: LibraryFilterData): void {
    this.data.set(libraryId, data)
  }

  /** `delete Database.libraryFilterData[id]` (`LibraryController.js:593`). */
  removeLibrary(libraryId: string): void {
    this.data.delete(libraryId)
  }

  /** Restore reset: drops every loaded library's filter data, so the next read reloads it from the DB. No legacy equivalent (legacy kept `Database.libraryFilterData` across a restore). */
  clear(): void {
    this.data.clear()
  }

  replaceTagInFilterData(oldTag: string, newTag: string): void {
    for (const d of this.data.values()) replaceIn(d.tags, oldTag, newTag)
  }

  removeTagFromFilterData(tag: string): void {
    for (const d of this.data.values()) d.tags = d.tags.filter((t) => t !== tag)
  }

  addTagsToFilterData(libraryId: string, tags: string[] | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && tags?.length) addMissing(d.tags, tags)
  }

  replaceGenreInFilterData(oldGenre: string, newGenre: string): void {
    for (const d of this.data.values()) replaceIn(d.genres, oldGenre, newGenre)
  }

  removeGenreFromFilterData(genre: string): void {
    for (const d of this.data.values()) d.genres = d.genres.filter((g) => g !== genre)
  }

  addGenresToFilterData(libraryId: string, genres: string[] | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && genres?.length) addMissing(d.genres, genres)
  }

  replaceNarratorInFilterData(libraryId: string, oldNarrator: string, newNarrator: string): void {
    const d = this.data.get(libraryId)
    if (d) replaceIn(d.narrators, oldNarrator, newNarrator)
  }

  removeNarratorFromFilterData(libraryId: string, narrator: string): void {
    const d = this.data.get(libraryId)
    if (d) d.narrators = d.narrators.filter((n) => n !== narrator)
  }

  addNarratorsToFilterData(libraryId: string, narrators: string[] | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && narrators?.length) addMissing(d.narrators, narrators)
  }

  removeSeriesFromFilterData(libraryId: string, seriesId: string): void {
    const d = this.data.get(libraryId)
    if (d) d.series = d.series.filter((se) => se.id !== seriesId)
  }

  addSeriesToFilterData(libraryId: string, seriesName: string, seriesId: string): void {
    const d = this.data.get(libraryId)
    if (d && !d.series.some((se) => se.id === seriesId)) d.series.push({ id: seriesId, name: seriesName })
  }

  removeAuthorFromFilterData(libraryId: string, authorId: string): void {
    const d = this.data.get(libraryId)
    if (d) d.authors = d.authors.filter((au) => au.id !== authorId)
  }

  addAuthorToFilterData(libraryId: string, authorName: string, authorId: string): void {
    const d = this.data.get(libraryId)
    if (d && !d.authors.some((au) => au.id === authorId)) d.authors.push({ id: authorId, name: authorName })
  }

  addPublisherToFilterData(libraryId: string, publisher: string | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && publisher && !d.publishers.includes(publisher)) d.publishers.push(publisher)
  }

  addPublishedDecadeToFilterData(libraryId: string, decade: string | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && decade && !d.publishedDecades.includes(decade)) d.publishedDecades.push(decade)
  }

  addLanguageToFilterData(libraryId: string, language: string | null | undefined): void {
    const d = this.data.get(libraryId)
    if (d && language && !d.languages.includes(language)) d.languages.push(language)
  }

  /** Legacy `checkAuthorExists`: the loaded entry's authors, else any author with that id (`Author.checkExistsById`, not scoped to the library). */
  async checkAuthorExists(libraryId: string, authorId: string): Promise<boolean> {
    const d = this.data.get(libraryId)
    if (!d) return (await this.db.$count(authors, eq(authors.id, authorId))) > 0
    return d.authors.some((au) => au.id === authorId)
  }

  /** Legacy `checkSeriesExists`: as `checkAuthorExists`, for series. */
  async checkSeriesExists(libraryId: string, seriesId: string): Promise<boolean> {
    const d = this.data.get(libraryId)
    if (!d) return (await this.db.$count(series, eq(series.id, seriesId))) > 0
    return d.series.some((se) => se.id === seriesId)
  }

  /** Legacy `getAuthorIdByName`: exact name in the loaded entry, else the DB's `lower(name)` match in the library (`Author.getByNameAndLibrary`). */
  async getAuthorIdByName(libraryId: string, authorName: string): Promise<string | null> {
    const d = this.data.get(libraryId)
    if (d) return d.authors.find((au) => au.name === authorName)?.id || null
    const [row] = await this.db
      .select({ id: authors.id })
      .from(authors)
      .where(and(sql`lower(${authors.name}) = ${authorName.toLowerCase()}`, eq(authors.libraryId, libraryId)))
      .limit(1)
    return row?.id || null
  }

  /** Legacy `getSeriesIdByName`: as `getAuthorIdByName`, for series (`Series.getByNameAndLibrary`). */
  async getSeriesIdByName(libraryId: string, seriesName: string): Promise<string | null> {
    const d = this.data.get(libraryId)
    if (d) return d.series.find((se) => se.name === seriesName)?.id || null
    const [row] = await this.db
      .select({ id: series.id })
      .from(series)
      .where(and(sql`lower(${series.name}) = ${seriesName.toLowerCase()}`, eq(series.libraryId, libraryId)))
      .limit(1)
    return row?.id || null
  }

  /** Recount the library's missing or invalid items; nothing when the library is not loaded. */
  async resetLibraryIssuesFilterData(libraryId: string): Promise<void> {
    // Legacy evaluates `libraryFilterData[libraryId]` before the await, so the count lands on the entry that was loaded then.
    const d = this.data.get(libraryId)
    if (!d) return
    d.numIssues = await this.db.$count(libraryItems, and(eq(libraryItems.libraryId, libraryId), or(eq(libraryItems.isMissing, true), eq(libraryItems.isInvalid, true))))
  }
}

/** Replace the first `oldValue` in place, keeping its index (legacy `splice(indexOf, 1, newValue)`). */
function replaceIn(list: string[], oldValue: string, newValue: string): void {
  const index = list.indexOf(oldValue)
  if (index >= 0) list.splice(index, 1, newValue)
}

function addMissing(list: string[], values: string[]): void {
  for (const v of values) if (!list.includes(v)) list.push(v)
}
