import { useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react'
import type { LibraryItem, PodcastMetadata } from '@/api/types/library-item'
import { podcastTypes } from '@/lib/constants'
import { applyPendingString, blurWithin, buildUpdatePayload, changedMetadata, pendingChipText, useFilterData } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { Checkbox } from '../ui/Checkbox'
import { Dropdown } from '../ui/Dropdown'
import { MultiSelect } from '../ui/MultiSelect'
import { TextareaWithLabel } from '../ui/TextareaWithLabel'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import type { DetailsEditChange, DetailsResult } from './BookDetailsEdit'

/** Legacy `PodcastDetailsEdit` `details`. */
export interface PodcastDetailsForm {
  title: string | null
  author: string
  description: string
  releaseDate: string
  genres: string[]
  feedUrl: string
  imageUrl: string
  itunesPageUrl: string
  itunesId: string
  itunesArtistId: string
  explicit: boolean
  language: string
  type: string
}

export type PodcastBatchDetails = Partial<PodcastDetailsForm> & { tags?: string[] }

/** The legacy `$refs.itemDetailsEdit` methods; `author` is the podcast's author text. */
export interface PodcastDetailsEditHandle {
  getDetails(): DetailsResult
  getTitleAndAuthorName(): { title: string | null; author: string }
  mapBatchDetails(details: PodcastBatchDetails, mapType?: 'overwrite' | 'append'): void
}

export interface PodcastDetailsEditProps {
  libraryItem: LibraryItem
  onChange?: (e: DetailsEditChange) => void
  onSubmit?: () => void
  ref?: Ref<PodcastDetailsEditHandle>
}

function initDetails(libraryItem: LibraryItem): { details: PodcastDetailsForm; tags: string[] } {
  const m = (libraryItem.media?.metadata ?? {}) as Partial<PodcastMetadata>
  return {
    details: {
      title: m.title ?? null,
      author: m.author || '',
      description: m.description || '',
      releaseDate: m.releaseDate || '',
      genres: [...(m.genres || [])],
      feedUrl: m.feedUrl || '',
      imageUrl: m.imageUrl || '',
      itunesPageUrl: m.itunesPageUrl || '',
      itunesId: m.itunesId || '',
      itunesArtistId: m.itunesArtistId || '',
      language: m.language || '',
      explicit: !!m.explicit,
      type: m.type || 'episodic'
    },
    tags: [...(libraryItem.media?.tags || [])]
  }
}

function checkForChanges(libraryItem: LibraryItem, details: PodcastDetailsForm, tags: string[]): DetailsResult {
  const metadata = changedMetadata(details as unknown as Record<string, unknown>, (libraryItem.media?.metadata ?? {}) as unknown as Record<string, unknown>, { stringArrayKeys: ['genres'] })
  return buildUpdatePayload(metadata, tags, libraryItem.media?.tags || [])
}

/** Legacy `widgets/PodcastDetailsEdit.vue`. A new `libraryItem` object re-inits the form (legacy watcher, P4-R19). */
export function PodcastDetailsEdit({ libraryItem, onChange, onSubmit, ref }: PodcastDetailsEditProps) {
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
  const genresRef = useRef<HTMLDivElement>(null)
  const tagsRef = useRef<HTMLDivElement>(null)
  const latest = useRef({ libraryItem, state, rendered: state, filterData, onChange })
  latest.current = { libraryItem, state, rendered: state, filterData, onChange }

  const commit = (next: { details: PodcastDetailsForm; tags: string[] }) => {
    latest.current.state = next
    setState(next)
    const { libraryItem: item, onChange: cb } = latest.current
    cb?.({ libraryItemId: item.id, hasChanges: checkForChanges(item, next.details, next.tags).hasChanges })
  }
  const update = (patch: Partial<PodcastDetailsForm>, tags?: string[]) => {
    const prev = latest.current.state
    commit({ details: { ...prev.details, ...patch }, tags: tags ?? prev.tags })
  }

  /** Legacy `forceBlur`: blur first (trim-whitespace inputs trim only then), then read the state and pending chip text. */
  const forceBlur = () => {
    const { state: s, rendered: r } = latest.current
    const pending = { genres: pendingChipText(genresRef, s.details.genres, r.details.genres), tags: pendingChipText(tagsRef, s.tags, r.tags) }
    blurWithin(formRef.current)
    const { state: current, filterData: fd } = latest.current
    const d = { ...current.details }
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
      return { title: d.title, author: d.author }
    },
    mapBatchDetails(batchDetails, mapType = 'overwrite') {
      const prev = latest.current.state
      const d: PodcastDetailsForm = { ...prev.details }
      let tags = prev.tags
      for (const key in batchDetails) {
        const k = key as keyof PodcastBatchDetails
        if (mapType === 'append') {
          if (k === 'tags') tags = [...new Set(tags.concat(batchDetails.tags ?? []))]
          else if (k === 'genres') d.genres = [...new Set(d.genres.concat(batchDetails.genres ?? []))]
        } else {
          if (k === 'tags') tags = [...(batchDetails.tags ?? [])]
          else if (k === 'genres') d.genres = [...(batchDetails.genres ?? [])]
          else (d as unknown as Record<string, unknown>)[k] = batchDetails[k]
        }
      }
      commit({ details: d, tags })
    }
  }))

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    onSubmit?.()
  }

  const typeItems = podcastTypes.map((e) => ({ text: strings[e.descriptionKey] || e.text, value: e.value as string }))

  return (
    <div className="w-full h-full relative">
      <form ref={formRef} className="w-full h-full px-4 py-6" onSubmit={submitForm}>
        <div className="flex -mx-1">
          <div className="w-1/2 px-1">
            <TextInputWithLabel value={details.title} onChange={(title) => update({ title })} label={strings.LabelTitle} trimWhitespace />
          </div>
          <div className="grow px-1">
            <TextInputWithLabel value={details.author} onChange={(author) => update({ author })} label={strings.LabelAuthor} trimWhitespace />
          </div>
        </div>

        <TextInputWithLabel value={details.feedUrl} onChange={(feedUrl) => update({ feedUrl })} label={strings.LabelRSSFeedURL} trimWhitespace className="mt-2" />

        <TextareaWithLabel value={details.description} onChange={(description) => update({ description })} rows={3} label={strings.LabelDescription} className="mt-2" />

        <div className="flex mt-2 -mx-1">
          <div ref={genresRef} className="w-1/2 px-1">
            <MultiSelect value={details.genres} onChange={(genres) => update({ genres })} label={strings.LabelGenres} items={filterData.genres ?? []} />
          </div>
          <div ref={tagsRef} className="grow px-1">
            <MultiSelect value={newTags} onChange={(tags) => update({}, tags)} label={strings.LabelTags} items={filterData.tags ?? []} />
          </div>
        </div>

        <div className="flex mt-2 -mx-1">
          <div className="w-1/4 px-1">
            <TextInputWithLabel value={details.releaseDate} onChange={(releaseDate) => update({ releaseDate })} label={strings.LabelReleaseDate} trimWhitespace />
          </div>
          <div className="w-1/4 px-1">
            <TextInputWithLabel value={details.itunesId} onChange={(itunesId) => update({ itunesId })} label="iTunes ID" trimWhitespace />
          </div>
          <div className="w-1/4 px-1">
            <TextInputWithLabel value={details.language} onChange={(language) => update({ language })} label={strings.LabelLanguage} trimWhitespace />
          </div>
          <div className="grow px-1 pt-6">
            <div className="flex justify-center">
              <Checkbox value={details.explicit} onChange={(explicit) => update({ explicit })} label={strings.LabelExplicit} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 text-base font-semibold" />
            </div>
          </div>
        </div>
        <div className="flex mt-2 -mx-1">
          <div className="w-1/4 px-1">
            <Dropdown value={details.type} onChange={(type) => update({ type })} label={strings.LabelPodcastType} items={typeItems} small className="max-w-52" />
          </div>
        </div>
      </form>
    </div>
  )
}
