import { describe, expect, test } from 'bun:test'
import { makeApp, useTempDir } from '../auth/helpers'
import { FilterDataCache, type LibraryFilterData } from '../../src/services/filter-data-cache'

useTempDir()

/** A loaded entry as legacy `libraryFilters.getFilterData` stores it. */
const entry = (over: Partial<LibraryFilterData> = {}): LibraryFilterData => ({
  authors: [{ id: 'au1', name: 'Ann' }],
  genres: ['Fantasy', 'Horror'],
  tags: ['a', 'b', 'c'],
  series: [{ id: 'se1', name: 'Saga' }],
  narrators: ['Nora', 'Ned'],
  languages: ['English'],
  publishers: ['Pub'],
  publishedDecades: ['1990'],
  bookCount: 1,
  authorCount: 1,
  seriesCount: 1,
  podcastCount: 0,
  numIssues: 0,
  loadedAt: 1,
  ...over
})

async function cache() {
  const { deps } = await makeApp()
  return { cache: new FilterDataCache({ db: deps.db }), deps }
}

describe('FilterDataCache (legacy Database.libraryFilterData)', () => {
  test('get/set/removeLibrary', async () => {
    const { cache: c } = await cache()
    expect(c.get('L1')).toBeUndefined()
    const data = entry()
    c.set('L1', data)
    expect(c.get('L1')).toBe(data)
    c.removeLibrary('L1')
    expect(c.get('L1')).toBeUndefined()
    c.removeLibrary('unknown')
  })

  test('clear drops every loaded library', async () => {
    const { cache: c, deps } = await cache()
    const author = deps.sqlite.query<{ id: string; libraryId: string }, []>('SELECT id, libraryId FROM authors LIMIT 1').get()!
    c.set(author.libraryId, entry())
    c.set('L2', entry())
    expect(await c.checkAuthorExists(author.libraryId, author.id)).toBe(false) // from the loaded entry
    c.clear()
    expect(c.get(author.libraryId)).toBeUndefined()
    expect(c.get('L2')).toBeUndefined()
    expect(await c.checkAuthorExists(author.libraryId, author.id)).toBe(true) // from the DB
  })

  test('tags: replace keeps the index in every library, remove filters every library, add skips unloaded libraries and duplicates', async () => {
    const { cache: c } = await cache()
    c.set('L1', entry())
    c.set('L2', entry({ tags: ['b'] }))
    c.replaceTagInFilterData('b', 'B')
    expect(c.get('L1')!.tags).toEqual(['a', 'B', 'c'])
    expect(c.get('L2')!.tags).toEqual(['B'])
    c.removeTagFromFilterData('B')
    expect(c.get('L1')!.tags).toEqual(['a', 'c'])
    expect(c.get('L2')!.tags).toEqual([])
    c.addTagsToFilterData('L1', ['c', 'd'])
    expect(c.get('L1')!.tags).toEqual(['a', 'c', 'd'])
    c.addTagsToFilterData('L3', ['x'])
    expect(c.get('L3')).toBeUndefined()
    c.addTagsToFilterData('L2', [])
    expect(c.get('L2')!.tags).toEqual([])
  })

  test('genres: replace, remove, add', async () => {
    const { cache: c } = await cache()
    c.set('L1', entry())
    c.replaceGenreInFilterData('Fantasy', 'SF')
    expect(c.get('L1')!.genres).toEqual(['SF', 'Horror'])
    c.replaceGenreInFilterData('missing', 'X')
    expect(c.get('L1')!.genres).toEqual(['SF', 'Horror'])
    c.removeGenreFromFilterData('Horror')
    expect(c.get('L1')!.genres).toEqual(['SF'])
    c.addGenresToFilterData('L1', ['SF', 'Drama'])
    expect(c.get('L1')!.genres).toEqual(['SF', 'Drama'])
    c.addGenresToFilterData('nope', ['x'])
    expect(c.get('nope')).toBeUndefined()
  })

  test('narrators: per library; replace keeps the index and ignores an unknown library', async () => {
    const { cache: c } = await cache()
    c.set('L1', entry())
    c.set('L2', entry())
    c.replaceNarratorInFilterData('L1', 'Nora', 'Nina')
    expect(c.get('L1')!.narrators).toEqual(['Nina', 'Ned'])
    expect(c.get('L2')!.narrators).toEqual(['Nora', 'Ned'])
    c.replaceNarratorInFilterData('unknown', 'Ned', 'X')
    expect(c.get('unknown')).toBeUndefined()
    c.removeNarratorFromFilterData('L1', 'Ned')
    expect(c.get('L1')!.narrators).toEqual(['Nina'])
    c.removeNarratorFromFilterData('unknown', 'Ned')
    c.addNarratorsToFilterData('L1', ['Nina', 'Nat'])
    expect(c.get('L1')!.narrators).toEqual(['Nina', 'Nat'])
    c.addNarratorsToFilterData('unknown', ['Nat'])
    expect(c.get('unknown')).toBeUndefined()
  })

  test('series and authors: add by id once, remove by id, unknown library ignored', async () => {
    const { cache: c } = await cache()
    c.set('L1', entry())
    c.addSeriesToFilterData('L1', 'Other name', 'se1')
    c.addSeriesToFilterData('L1', 'Two', 'se2')
    expect(c.get('L1')!.series).toEqual([{ id: 'se1', name: 'Saga' }, { id: 'se2', name: 'Two' }])
    c.removeSeriesFromFilterData('L1', 'se1')
    expect(c.get('L1')!.series).toEqual([{ id: 'se2', name: 'Two' }])
    c.addAuthorToFilterData('L1', 'Other name', 'au1')
    c.addAuthorToFilterData('L1', 'Bob', 'au2')
    expect(c.get('L1')!.authors).toEqual([{ id: 'au1', name: 'Ann' }, { id: 'au2', name: 'Bob' }])
    c.removeAuthorFromFilterData('L1', 'au1')
    expect(c.get('L1')!.authors).toEqual([{ id: 'au2', name: 'Bob' }])
    c.addSeriesToFilterData('unknown', 'S', 'se9')
    c.addAuthorToFilterData('unknown', 'A', 'au9')
    c.removeSeriesFromFilterData('unknown', 'se9')
    c.removeAuthorFromFilterData('unknown', 'au9')
    expect(c.get('unknown')).toBeUndefined()
  })

  test('publisher, published decade, language: add once, skip empty values and unloaded libraries', async () => {
    const { cache: c } = await cache()
    c.set('L1', entry())
    c.addPublisherToFilterData('L1', 'Pub')
    c.addPublisherToFilterData('L1', '')
    c.addPublisherToFilterData('L1', 'Press')
    c.addPublishedDecadeToFilterData('L1', '1990')
    c.addPublishedDecadeToFilterData('L1', '2000')
    c.addLanguageToFilterData('L1', null)
    c.addLanguageToFilterData('L1', 'French')
    expect(c.get('L1')!.publishers).toEqual(['Pub', 'Press'])
    expect(c.get('L1')!.publishedDecades).toEqual(['1990', '2000'])
    expect(c.get('L1')!.languages).toEqual(['English', 'French'])
    c.addPublisherToFilterData('unknown', 'Pub')
    c.addPublishedDecadeToFilterData('unknown', '1990')
    c.addLanguageToFilterData('unknown', 'English')
    expect(c.get('unknown')).toBeUndefined()
  })

  test('resetLibraryIssuesFilterData counts missing or invalid items of the library; no-op when not loaded', async () => {
    const { cache: c, deps } = await cache()
    const libraryId = deps.sqlite.query<{ libraryId: string }, []>('SELECT libraryId FROM libraryItems LIMIT 1').get()!.libraryId
    deps.sqlite.run('UPDATE libraryItems SET isMissing = 1 WHERE id = (SELECT id FROM libraryItems WHERE libraryId = ? LIMIT 1)', [libraryId])
    deps.sqlite.run('UPDATE libraryItems SET isInvalid = 1 WHERE id = (SELECT id FROM libraryItems WHERE libraryId = ? ORDER BY id DESC LIMIT 1)', [libraryId])
    const expected = deps.sqlite.query<{ n: number }, [string]>('SELECT count(*) AS n FROM libraryItems WHERE libraryId = ? AND (isMissing = 1 OR isInvalid = 1)').get(libraryId)!.n
    expect(expected).toBeGreaterThan(0)
    c.set(libraryId, entry({ numIssues: 99 }))
    await c.resetLibraryIssuesFilterData(libraryId)
    expect(c.get(libraryId)!.numIssues).toBe(expected)
    await c.resetLibraryIssuesFilterData('unknown')
    expect(c.get('unknown')).toBeUndefined()
  })

  test('author and series lookups read the loaded entry (exact name), else the DB (any library by id, name case-insensitive in the library)', async () => {
    const { cache: c, deps } = await cache()
    const author = deps.sqlite.query<{ id: string; name: string; libraryId: string }, []>('SELECT id, name, libraryId FROM authors LIMIT 1').get()!
    const series = deps.sqlite.query<{ id: string; name: string; libraryId: string }, []>('SELECT id, name, libraryId FROM series LIMIT 1').get()!
    // Not loaded: legacy's model queries.
    expect(await c.checkAuthorExists('any-library', author.id)).toBe(true)
    expect(await c.checkAuthorExists(author.libraryId, 'no-such-id')).toBe(false)
    expect(await c.checkSeriesExists('any-library', series.id)).toBe(true)
    expect(await c.checkSeriesExists(series.libraryId, 'no-such-id')).toBe(false)
    expect(await c.getAuthorIdByName(author.libraryId, author.name.toUpperCase())).toBe(author.id)
    expect(await c.getAuthorIdByName('other-library', author.name)).toBeNull()
    expect(await c.getSeriesIdByName(series.libraryId, series.name.toUpperCase())).toBe(series.id)
    expect(await c.getSeriesIdByName(series.libraryId, 'no such series')).toBeNull()
    // Loaded: only the cached lists count, names match exactly.
    c.set('L1', entry())
    expect(await c.checkAuthorExists('L1', 'au1')).toBe(true)
    expect(await c.checkAuthorExists('L1', author.id)).toBe(false)
    expect(await c.checkSeriesExists('L1', 'se1')).toBe(true)
    expect(await c.checkSeriesExists('L1', series.id)).toBe(false)
    expect(await c.getAuthorIdByName('L1', 'Ann')).toBe('au1')
    expect(await c.getAuthorIdByName('L1', 'ann')).toBeNull()
    expect(await c.getSeriesIdByName('L1', 'Saga')).toBe('se1')
    expect(await c.getSeriesIdByName('L1', 'saga')).toBeNull()
  })
})
