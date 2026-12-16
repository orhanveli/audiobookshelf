import { create } from 'zustand'

/** Legacy `store/user.js` `settings` (defaults at lines 4–22), persisted to localStorage `userSettings` as the same JSON. */
export interface UserSettings {
  orderBy: string
  orderDesc: boolean
  filterBy: string
  playbackRate: number
  playbackRateIncrementDecrement: number
  bookshelfCoverSize: number
  collapseSeries: boolean
  collapseBookSeries: boolean
  showSubtitles: boolean
  useChapterTrack: boolean
  seriesSortBy: string
  seriesSortDesc: boolean
  seriesFilterBy: string
  authorSortBy: string
  authorSortDesc: boolean
  jumpForwardAmount: number
  jumpBackwardAmount: number
}

const defaults: UserSettings = {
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

export const useUserSettings = create<{ settings: UserSettings }>()(() => ({ settings: { ...defaults } }))

function mergeKnown(base: UserSettings, patch: Partial<Record<string, unknown>>): { settings: UserSettings; changed: boolean } {
  const settings: Record<string, unknown> = { ...base }
  let changed = false
  for (const key of Object.keys(base)) {
    if (patch[key] !== undefined && settings[key] !== patch[key]) {
      settings[key] = patch[key]
      changed = true
    }
  }
  return { settings: settings as unknown as UserSettings, changed }
}

/** Legacy `user/updateUserSettings`: merges only known keys; no-op when nothing changes. */
export function updateUserSettings(patch: Partial<UserSettings>): void {
  const { settings, changed } = mergeKnown(useUserSettings.getState().settings, patch)
  if (!changed) return
  localStorage.setItem('userSettings', JSON.stringify(settings))
  useUserSettings.setState({ settings })
}

/** Legacy `user/loadUserSettings`: applies the known keys of localStorage `userSettings` (called after login). */
export function loadUserSettings(): void {
  try {
    const raw = localStorage.getItem('userSettings')
    if (!raw) return
    const { settings } = mergeKnown(useUserSettings.getState().settings, JSON.parse(raw) as Record<string, unknown>)
    localStorage.setItem('userSettings', JSON.stringify(settings))
    useUserSettings.setState({ settings })
  } catch (error) {
    console.error('Failed to load userSettings from local storage', error)
  }
}

/** Legacy `user/checkUpdateLibrarySortFilter`: keeps sort and filter valid when switching to a library of another media type. */
export function checkUpdateLibrarySortFilter(mediaType: 'book' | 'podcast'): void {
  const { orderBy, filterBy } = useUserSettings.getState().settings
  const update: Partial<UserSettings> = {}
  if (mediaType == 'podcast') {
    if (orderBy == 'media.metadata.authorName' || orderBy == 'media.metadata.authorNameLF') update.orderBy = 'media.metadata.author'
    if (orderBy == 'media.duration') update.orderBy = 'media.numTracks'
    if (orderBy == 'media.metadata.publishedYear' || orderBy == 'progress') update.orderBy = 'media.metadata.title'
    const invalidFilters = ['series', 'authors', 'narrators', 'publishers', 'publishedDecades', 'languages', 'progress', 'issues', 'ebooks', 'abridged']
    if (invalidFilters.includes((filterBy || '').split('.').shift() ?? '')) update.filterBy = 'all'
  } else {
    if (orderBy == 'media.metadata.author') update.orderBy = 'media.metadata.authorName'
    if (orderBy == 'media.numTracks') update.orderBy = 'media.duration'
  }
  if (Object.keys(update).length) updateUserSettings(update)
}

export function sizeMultiplier(): number {
  return useUserSettings.getState().settings.bookshelfCoverSize / 120
}
