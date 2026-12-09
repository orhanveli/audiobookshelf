import { describe, expect, test } from 'vitest'
import { encode } from '@/lib/encode'
import { useUserSettings, type UserSettings } from '@/stores/user-settings'
import { buildBookshelfQuery } from './bookshelf'

const defaults = (): UserSettings => ({ ...useUserSettings.getInitialState().settings })

describe('buildBookshelfQuery (legacy LazyBookshelf buildSearchParams)', () => {
  test('items: default settings omit filter all and send sort and desc', () => {
    expect(buildBookshelfQuery('items', defaults(), { isPodcast: false })).toBe('sort=media.metadata.title&desc=0')
  })

  test('items: filter, descending sort and collapseseries only for books with collapseSeries', () => {
    const settings = { ...defaults(), filterBy: 'genres.RmFudGFzeQ%3D%3D', orderBy: 'addedAt', orderDesc: true, collapseSeries: true }
    expect(buildBookshelfQuery('items', settings, { isPodcast: false })).toBe('filter=genres.RmFudGFzeQ%253D%253D&sort=addedAt&desc=1&collapseseries=1')
    expect(buildBookshelfQuery('items', settings, { isPodcast: true })).toBe('filter=genres.RmFudGFzeQ%253D%253D&sort=addedAt&desc=1')
  })

  test('items: no orderBy sends no sort', () => {
    expect(buildBookshelfQuery('items', { ...defaults(), orderBy: '' }, { isPodcast: false })).toBe('')
  })

  test('series: sort, desc and the series filter, all included', () => {
    expect(buildBookshelfQuery('series', defaults(), { isPodcast: false })).toBe('sort=name&desc=0&filter=all')
    expect(buildBookshelfQuery('series', { ...defaults(), seriesSortBy: 'numBooks', seriesSortDesc: true, seriesFilterBy: 'progress.ZmluaXNoZWQ%3D' }, { isPodcast: false })).toBe('sort=numBooks&desc=1&filter=progress.ZmluaXNoZWQ%253D')
  })

  test('series-books: filter series.<encoded id>, collapseseries with collapseBookSeries', () => {
    const seriesId = 'a1b2-c3'
    expect(buildBookshelfQuery('series-books', defaults(), { seriesId, isPodcast: false })).toBe(new URLSearchParams({ filter: `series.${encode(seriesId)}` }).toString())
    expect(buildBookshelfQuery('series-books', defaults(), { seriesId, isPodcast: false })).toBe('filter=series.YTFiMi1jMw%253D%253D')
    expect(buildBookshelfQuery('series-books', { ...defaults(), collapseBookSeries: true, collapseSeries: true, filterBy: 'issues' }, { seriesId, isPodcast: false })).toBe('filter=series.YTFiMi1jMw%253D%253D&collapseseries=1')
  })

  test('authors: author sort and desc', () => {
    expect(buildBookshelfQuery('authors', defaults(), { isPodcast: false })).toBe('sort=name&desc=0')
    expect(buildBookshelfQuery('authors', { ...defaults(), authorSortBy: 'numBooks', authorSortDesc: true }, { isPodcast: false })).toBe('sort=numBooks&desc=1')
  })

  test('collections and search send nothing', () => {
    const settings = { ...defaults(), filterBy: 'issues', collapseSeries: true }
    expect(buildBookshelfQuery('collections', settings, { isPodcast: false })).toBe('')
    expect(buildBookshelfQuery('search', settings, { isPodcast: false })).toBe('')
  })

  test('playlists fall through to the item filter and sort like legacy', () => {
    expect(buildBookshelfQuery('playlists', { ...defaults(), filterBy: 'issues', collapseSeries: true }, { isPodcast: false })).toBe('filter=issues&sort=media.metadata.title&desc=0&collapseseries=1')
  })
})
