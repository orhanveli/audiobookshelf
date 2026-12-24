import { useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react'
import type { AuthorRef, BookMetadata, LibraryItem } from '@/api/types/library-item'
import type { SeriesItem } from '@/api/types/item-edit'
import { applyPendingEntity, applyPendingString, blurWithin, buildUpdatePayload, changedMetadata, pendingChipText, useFilterData } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { Checkbox } from '../ui/Checkbox'
import { MultiSelect } from '../ui/MultiSelect'
import { MultiSelectQueryInput, type QueryItem } from '../ui/MultiSelectQueryInput'
import { RichTextEditor } from '../ui/RichTextEditor'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { SeriesInputWidget } from './SeriesInputWidget'

/** Legacy `BookDetailsEdit` `details`. */
export interface BookDetailsForm {
  title: string | null
  subtitle: string | null
  description: string | null
  authors: AuthorRef[]
  narrators: string[]
  series: SeriesItem[]
  publishedYear: string | null
  publisher: string | null
  language: string | null
  isbn: string | null
  asin: string | null
  genres: string[]
  explicit: boolean
  abridged: boolean
}

/** What batch edit maps onto the form (legacy `mapBatchDetails` input): form keys plus `tags`. */
export type BookBatchDetails = Partial<BookDetailsForm> & { tags?: string[] }

export interface DetailsResult {
  updatePayload: { metadata?: Record<string, unknown>; tags?: string[] }
  hasChanges: boolean
}

/** The legacy `$refs.itemDetailsEdit` methods (`batch/index.vue`, `tabs/Details.vue`). */
export interface BookDetailsEditHandle {
  getDetails(): DetailsResult
  getTitleAndAuthorName(): { title: string | null; author: string }
  mapBatchDetails(details: BookBatchDetails, mapType?: 'overwrite' | 'append'): void
}

export interface DetailsEditChange {
  libraryItemId: string
  hasChanges: boolean
}

export interface BookDetailsEditProps {
  libraryItem: LibraryItem
  /** Legacy `@change`: after every edit. */
  onChange?: (e: DetailsEditChange) => void
  /** Legacy `@submit`: the form was submitted (Enter). */
  onSubmit?: () => void
  ref?: Ref<BookDetailsEditHandle>
}

function initDetails(libraryItem: LibraryItem): { details: BookDetailsForm; tags: string[] } {
  const m = (libraryItem.media?.metadata ?? {}) as Partial<BookMetadata>
  return {
    details: {
      title: m.title ?? null,
      subtitle: m.subtitle ?? null,
      description: m.description ?? null,
      authors: (m.authors || []).map((se) => ({ ...se })),
      narrators: [...(m.narrators || [])],
      series: (m.series || []).map((se) => ({ ...se })),
      publishedYear: m.publishedYear ?? null,
      publisher: m.publisher || null,
      language: m.language || null,
      isbn: m.isbn || null,
      asin: m.asin || null,
      genres: [...(m.genres || [])],
      explicit: !!m.explicit,
      abridged: !!m.abridged
    },
    tags: [...(libraryItem.media?.tags || [])]
  }
}

function checkForChanges(libraryItem: LibraryItem, details: BookDetailsForm, tags: string[]): DetailsResult {
  const metadata = changedMetadata(details as unknown as Record<string, unknown>, (libraryItem.media?.metadata ?? {}) as unknown as Record<string, unknown>, { stringArrayKeys: ['narrators', 'genres'], objectArrayKeys: ['authors', 'series'] })
  return buildUpdatePayload(metadata, tags, libraryItem.media?.tags || [])
}

/** Legacy `widgets/BookDetailsEdit.vue`. A new `libraryItem` object re-inits the form, unsaved edits included (legacy watcher, P4-R19). */
export function BookDetailsEdit({ libraryItem, onChange, onSubmit, ref }: BookDetailsEditProps) {
  const strings = useStrings()
  const filterData = useFilterData()
  const [initFor, setInitFor] = useState(libraryItem)
  const [state, setState] = useState(() => initDetails(libraryItem))
  if (initFor !== libraryItem) {
    setInitFor(libraryItem)
    setState(initDetails(libraryItem))
  }
  const { details, tags: newTags } = state
  const formRef = useRef<HTMLFormElement>(null)
  const authorsRef = useRef<HTMLDivElement>(null)
  const genresRef = useRef<HTMLDivElement>(null)
  const tagsRef = useRef<HTMLDivElement>(null)
  const narratorsRef = useRef<HTMLDivElement>(null)
  const latest = useRef({ libraryItem, state, rendered: state, filterData, onChange })
  latest.current = { libraryItem, state, rendered: state, filterData, onChange }

  const emitChange = (next: { details: BookDetailsForm; tags: string[] }) => {
    const { libraryItem: item, onChange: cb } = latest.current
    cb?.({ libraryItemId: item.id, hasChanges: checkForChanges(item, next.details, next.tags).hasChanges })
  }
  const update = (patch: Partial<BookDetailsForm>, tags?: string[]) => {
    const prev = latest.current.state
    const next = { details: { ...prev.details, ...patch }, tags: tags ?? prev.tags }
    latest.current.state = next
    setState(next)
    emitChange(next)
  }

  /**
   * Legacy `forceBlur`: blur the focused input (a trim-whitespace input trims only then, synchronously through `update`),
   * then read the state, plus text typed in a chip input but not entered.
   */
  const forceBlur = () => {
    const { state: s, rendered: r } = latest.current
    const pending = { authors: pendingChipText(authorsRef, s.details.authors, r.details.authors), narrators: pendingChipText(narratorsRef, s.details.narrators, r.details.narrators), genres: pendingChipText(genresRef, s.details.genres, r.details.genres), tags: pendingChipText(tagsRef, s.tags, r.tags) }
    blurWithin(formRef.current)
    const { state: current, filterData: fd } = latest.current
    const d = { ...current.details }
    d.authors = applyPendingEntity(d.authors, fd.authors ?? [], pending.authors) as AuthorRef[]
    d.narrators = applyPendingString(d.narrators, fd.narrators ?? [], pending.narrators)
    d.genres = applyPendingString(d.genres, fd.genres ?? [], pending.genres)
    const tags = applyPendingString(current.tags, fd.tags ?? [], pending.tags)
    return { details: d, tags }
  }

  useImperativeHandle(ref, () => ({
    getDetails() {
      const { details: d, tags } = forceBlur()
      return checkForChanges(latest.current.libraryItem, d, tags)
    },
    getTitleAndAuthorName() {
      const { details: d } = forceBlur()
      return { title: d.title, author: (d.authors || []).map((au) => au.name).join(', ') }
    },
    mapBatchDetails(batchDetails, mapType = 'overwrite') {
      const prev = latest.current.state
      const d: BookDetailsForm = { ...prev.details }
      let tags = prev.tags
      for (const key in batchDetails) {
        const k = key as keyof BookBatchDetails
        if (mapType === 'append') {
          if (k === 'tags') tags = [...new Set(tags.concat(batchDetails.tags ?? []))]
          else if (k === 'genres' || k === 'narrators') d[k] = [...new Set(d[k].concat(batchDetails[k] ?? []))]
          else if (k === 'authors' || k === 'series') {
            const list: { id: string; name: string }[] = [...d[k]]
            for (const detail of batchDetails[k] ?? []) {
              const existingDetail = list.find((_d) => _d.name.toLowerCase() == detail.name.toLowerCase().trim() || _d.id == detail.id)
              if (!existingDetail) list.push({ ...detail })
            }
            ;(d as unknown as Record<string, unknown>)[k] = list
          }
        } else {
          if (k === 'tags') tags = [...(batchDetails.tags ?? [])]
          else if (k === 'genres' || k === 'narrators') d[k] = [...(batchDetails[k] ?? [])]
          else if (k === 'authors' || k === 'series') (d as unknown as Record<string, unknown>)[k] = (batchDetails[k] ?? []).map((i) => ({ ...i }))
          else (d as unknown as Record<string, unknown>)[k] = batchDetails[k]
        }
      }
      const next = { details: d, tags }
      latest.current.state = next
      setState(next)
      emitChange(next)
    }
  }))

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    onSubmit?.()
  }

  return (
    <div className="w-full h-full relative">
      <form ref={formRef} className="w-full h-full px-2 md:px-4 py-6" onSubmit={submitForm}>
        <div className="flex flex-wrap -mx-1">
          <div className="w-full md:w-1/2 px-1">
            <TextInputWithLabel value={details.title} onChange={(title) => update({ title })} label={strings.LabelTitle} trimWhitespace />
          </div>
          <div className="grow px-1 mt-2 md:mt-0">
            <TextInputWithLabel value={details.subtitle} onChange={(subtitle) => update({ subtitle })} label={strings.LabelSubtitle} trimWhitespace />
          </div>
        </div>

        <div className="flex flex-wrap mt-2 -mx-1">
          <div ref={authorsRef} className="w-full md:w-3/4 px-1">
            {/* Authors filter only contains authors in this library, uses filter data */}
            <MultiSelectQueryInput value={details.authors as QueryItem[]} onChange={(authors) => update({ authors: authors as AuthorRef[] })} label={strings.LabelAuthors} filterKey="authors" />
          </div>
          <div className="grow px-1 mt-2 md:mt-0">
            <TextInputWithLabel value={details.publishedYear} onChange={(publishedYear) => update({ publishedYear })} type="number" label={strings.LabelPublishYear} />
          </div>
        </div>

        <div className="flex mt-2 -mx-1">
          <div className="grow px-1">
            <SeriesInputWidget value={details.series} onChange={(series) => update({ series })} />
          </div>
        </div>

        <div className="mt-2">
          <RichTextEditor value={details.description} onChange={(description) => update({ description })} label={strings.LabelDescription} />
        </div>

        <div className="flex flex-wrap mt-2 -mx-1">
          <div ref={genresRef} className="w-full md:w-1/2 px-1">
            <MultiSelect value={details.genres} onChange={(genres) => update({ genres })} label={strings.LabelGenres} items={filterData.genres ?? []} />
          </div>
          <div ref={tagsRef} className="grow px-1 mt-2 md:mt-0">
            <MultiSelect value={newTags} onChange={(tags) => update({}, tags)} label={strings.LabelTags} items={filterData.tags ?? []} />
          </div>
        </div>

        <div className="flex flex-wrap mt-2 -mx-1">
          <div ref={narratorsRef} className="w-full md:w-1/2 px-1">
            <MultiSelect value={details.narrators} onChange={(narrators) => update({ narrators })} label={strings.LabelNarrators} items={filterData.narrators ?? []} />
          </div>
          <div className="w-1/2 md:w-1/4 px-1 mt-2 md:mt-0">
            <TextInputWithLabel value={details.isbn} onChange={(isbn) => update({ isbn })} label="ISBN" trimWhitespace />
          </div>
          <div className="w-1/2 md:w-1/4 px-1 mt-2 md:mt-0">
            <TextInputWithLabel value={details.asin} onChange={(asin) => update({ asin })} label="ASIN" trimWhitespace />
          </div>
        </div>

        <div className="flex flex-wrap mt-2 -mx-1">
          <div className="w-full md:w-1/4 px-1">
            <TextInputWithLabel value={details.publisher} onChange={(publisher) => update({ publisher })} label={strings.LabelPublisher} trimWhitespace />
          </div>
          <div className="w-1/2 md:w-1/4 px-1 mt-2 md:mt-0">
            <TextInputWithLabel value={details.language} onChange={(language) => update({ language })} label={strings.LabelLanguage} trimWhitespace />
          </div>
          <div className="grow px-1 pt-6 mt-2 md:mt-0">
            <div className="flex justify-center">
              <Checkbox value={details.explicit} onChange={(explicit) => update({ explicit })} label={strings.LabelExplicit} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 text-base font-semibold" />
            </div>
          </div>
          <div className="grow px-1 pt-6 mt-2 md:mt-0">
            <div className="flex justify-center">
              <Checkbox value={details.abridged} onChange={(abridged) => update({ abridged })} label={strings.LabelAbridged} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 text-base font-semibold" />
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}
