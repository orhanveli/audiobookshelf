import { useEffect } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { useStrings } from '@/lib/i18n'
import { useUserSettings } from '@/stores/user-settings'
import { SortMenu, type SortSelectItem } from './SortSelect'

export interface LibrarySortSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  descending: boolean
  /** Legacy `descending.sync`. */
  onDescendingChange: (descending: boolean) => void
  /** Legacy `@change`. */
  onCommit?: (value: string) => void
  className?: string
}

const defaultsToAsc = (val: string) => val == 'media.metadata.title' || val == 'media.metadata.author' || val == 'media.metadata.authorName' || val == 'media.metadata.authorNameLF' || val == 'sequence'

/** Legacy `components/controls/LibrarySortSelect.vue`: the library item sort of the bookshelf toolbar. */
export function LibrarySortSelect({ value, onChange, descending, onDescendingChange, onCommit, className }: LibrarySortSelectProps) {
  const strings = useStrings()
  const isPodcast = useCurrentLibrary()?.mediaType === 'podcast'
  const filterBy = useUserSettings((s) => s.settings.filterBy)

  const podcastItems: SortSelectItem[] = [
    { text: strings.LabelTitle, value: 'media.metadata.title' },
    { text: strings.LabelAuthor, value: 'media.metadata.author' },
    { text: strings.LabelAddedAt, value: 'addedAt' },
    { text: strings.LabelSize, value: 'size' },
    { text: strings.LabelNumberOfEpisodes, value: 'media.numTracks' },
    { text: strings.LabelFileBirthtime, value: 'birthtimeMs' },
    { text: strings.LabelFileModified, value: 'mtimeMs' },
    { text: strings.LabelRandomly, value: 'random' }
  ]
  const bookItems: SortSelectItem[] = [
    { text: strings.LabelTitle, value: 'media.metadata.title' },
    { text: strings.LabelAuthorFirstLast, value: 'media.metadata.authorName' },
    { text: strings.LabelAuthorLastFirst, value: 'media.metadata.authorNameLF' },
    { text: strings.LabelPublishYear, value: 'media.metadata.publishedYear' },
    { text: strings.LabelAddedAt, value: 'addedAt' },
    { text: strings.LabelSize, value: 'size' },
    { text: strings.LabelDuration, value: 'media.duration' },
    { text: strings.LabelFileBirthtime, value: 'birthtimeMs' },
    { text: strings.LabelFileModified, value: 'mtimeMs' },
    { text: strings.LabelLibrarySortByProgress, value: 'progress' },
    { text: strings.LabelLibrarySortByProgressStarted, value: 'progress.createdAt' },
    { text: strings.LabelLibrarySortByProgressFinished, value: 'progress.finishedAt' },
    { text: strings.LabelRandomly, value: 'random' }
  ]
  const items = isPodcast ? podcastItems : filterBy.startsWith('series.') ? [...bookItems, { text: strings.LabelSequence, value: 'sequence' }] : bookItems
  const isKnown = items.some((i) => i.value === value)
  const first = items[0].value

  // Legacy `selectItems` reset an unknown sort to the first item while computing (no `change` event)
  useEffect(() => {
    if (isKnown) return
    onChange(first)
    onDescendingChange(!defaultsToAsc(first))
  }, [isKnown, first, onChange, onDescendingChange])

  const lookup = value?.startsWith('book.') ? value.replace('book.', 'media.metadata.') : value
  const selectedText = (value && items.find((i) => i.value === lookup)?.text) || ''

  return <SortMenu value={value} onChange={onChange} descending={descending} onDescendingChange={onDescendingChange} items={items} onCommit={onCommit} className={className} selectedText={selectedText} onPick={(val) => defaultsToAsc(val) && onDescendingChange(false)} buttonClassName="bg-fg sm:text-sm" menuClassName="max-h-96" menuStyle={{ maxHeight: 'calc(100vh - 125px)' }} />
}
