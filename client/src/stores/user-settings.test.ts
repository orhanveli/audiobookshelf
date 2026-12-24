import { expect, test } from 'vitest'
import { checkUpdateLibrarySortFilter, sizeMultiplier, updateUserSettings, useUserSettings } from './user-settings'

const legacyDefaults = {
  orderBy: 'media.metadata.title',
  orderDesc: false,
  filterBy: 'all',
  playbackRate: 1,
  playbackRateIncrementDecrement: 0.1,
  bookshelfCoverSize: 120,
  collapseSeries: false,
  collapseBookSeries: false,
  showSubtitles: false,
  useChapterTrack: false,
  seriesSortBy: 'name',
  seriesSortDesc: false,
  seriesFilterBy: 'all',
  authorSortBy: 'name',
  authorSortDesc: false,
  jumpForwardAmount: 10,
  jumpBackwardAmount: 10
}

test('defaults equal legacy store/user.js', () => {
  expect(useUserSettings.getState().settings).toEqual(legacyDefaults)
  expect(sizeMultiplier()).toBe(1)
})

test('updateUserSettings stores only known keys, with the legacy JSON in localStorage', () => {
  updateUserSettings({ orderBy: 'media.duration', bookshelfCoverSize: 180, bogus: 1 } as never)
  expect(useUserSettings.getState().settings.orderBy).toBe('media.duration')
  expect(sizeMultiplier()).toBe(1.5)
  const stored = JSON.parse(localStorage.getItem('userSettings') ?? '{}')
  expect(stored).toEqual({ ...legacyDefaults, orderBy: 'media.duration', bookshelfCoverSize: 180 })
  expect(stored).not.toHaveProperty('bogus')
})

test('updateUserSettings with nothing changed writes nothing', () => {
  updateUserSettings({ orderBy: 'media.metadata.title' })
  expect(localStorage.getItem('userSettings')).toBeNull()
})

test('checkUpdateLibrarySortFilter("podcast") resets book-only sort and filter like legacy', () => {
  updateUserSettings({ orderBy: 'media.duration', filterBy: 'series.abc' })
  checkUpdateLibrarySortFilter('podcast')
  expect(useUserSettings.getState().settings).toMatchObject({ orderBy: 'media.numTracks', filterBy: 'all' })

  updateUserSettings({ orderBy: 'media.metadata.authorNameLF' })
  checkUpdateLibrarySortFilter('podcast')
  expect(useUserSettings.getState().settings.orderBy).toBe('media.metadata.author')

  checkUpdateLibrarySortFilter('book')
  expect(useUserSettings.getState().settings.orderBy).toBe('media.metadata.authorName')
})
