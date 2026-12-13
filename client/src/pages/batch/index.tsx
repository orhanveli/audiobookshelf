import { useBlocker, useLoaderData, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { LibraryItem } from '@/api/types/library-item'
import { BookDetailsEdit, type BookBatchDetails, type DetailsResult } from '@/components/widgets/BookDetailsEdit'
import { PodcastDetailsEdit, type PodcastBatchDetails } from '@/components/widgets/PodcastDetailsEdit'
import { Btn } from '@/components/ui/Btn'
import { Checkbox } from '@/components/ui/Checkbox'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { MultiSelect } from '@/components/ui/MultiSelect'
import { MultiSelectQueryInput, type QueryItem } from '@/components/ui/MultiSelectQueryInput'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Tooltip } from '@/components/ui/Tooltip'
import { routerBasePath } from '@/config'
import { browser } from '@/lib/browser'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { applyPendingEntity, applyPendingString, blurWithin, pendingChipText, useFilterData } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

type MapType = 'overwrite' | 'append'

/** Legacy `batchDetails` (populate may set any key to `undefined`, like legacy). */
interface BatchDetails {
  subtitle: string | null
  authors: QueryItem[] | null
  publishedYear: string | null
  series: string[]
  genres: string[]
  tags: string[]
  narrators: string[]
  publisher: string | null
  language: string | null
  explicit: boolean
  abridged: boolean
}
type BatchKey = keyof BatchDetails

const emptyDetails = (): BatchDetails => ({ subtitle: null, authors: null, publishedYear: null, series: [], genres: [], tags: [], narrators: [], publisher: null, language: null, explicit: false, abridged: false })
const emptyUsage = (): Record<BatchKey, boolean> => ({ subtitle: false, authors: false, publishedYear: false, series: false, genres: false, tags: false, narrators: false, publisher: false, language: false, explicit: false, abridged: false })
const appendableKeys: BatchKey[] = ['authors', 'genres', 'tags', 'narrators', 'series']

/** What the page calls on each item's `BookDetailsEdit` / `PodcastDetailsEdit` (legacy `$refs['itemForm-<id>']`). */
interface ItemFormHandle {
  getDetails(): DetailsResult
  mapBatchDetails(details: BookBatchDetails & PodcastBatchDetails, mapType?: MapType): void
}

/** Legacy `pages/batch/index.vue`: edit the details of the bookshelf's selected items, or map shared details onto all of them. */
export function Page() {
  const strings = useStrings()
  const navigate = useNavigate()
  const { mediaType, libraryItems } = useLoaderData({ from: '/_authed/batch/' })
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const filterData = useFilterData()
  const isPodcastLibrary = mediaType === 'podcast'

  const [isProcessing, setIsProcessing] = useState(false)
  const [isScrollable, setIsScrollable] = useState(false)
  const [mapDetailsType, setMapDetailsType] = useState<MapType>('overwrite')
  const [batchDetails, setBatchDetails] = useState<BatchDetails>(emptyDetails)
  const [selectedBatchUsage, setSelectedBatchUsage] = useState(emptyUsage)
  const [openMapOptions, setOpenMapOptions] = useState(false)
  const [itemsWithChanges, setItemsWithChanges] = useState<string[]>([])

  const pageRef = useRef<HTMLDivElement>(null)
  const mapFormRef = useRef<HTMLDivElement>(null)
  const chipRefs = { authors: useRef<HTMLDivElement>(null), series: useRef<HTMLDivElement>(null), genres: useRef<HTMLDivElement>(null), tags: useRef<HTMLDivElement>(null), narrators: useRef<HTMLDivElement>(null) }
  const forms = useRef(new Map<string, ItemFormHandle>())

  const isMapOverwrite = mapDetailsType === 'overwrite'
  const isMapAppend = mapDetailsType === 'append'
  const series = filterData.series ?? []
  const existingSeriesNames = series.map((se) => se.name)
  const hasSelectedBatchUsage = Object.values(selectedBatchUsage).some((b) => !!b)
  const hasChanges = itemsWithChanges.length > 0

  const rendered = useRef(batchDetails)
  rendered.current = batchDetails
  const hasChangesRef = useRef(hasChanges)
  hasChangesRef.current = hasChanges

  useEffect(() => {
    const page = pageRef.current
    if (page && page.scrollHeight > page.clientHeight) setIsScrollable(true)
  }, [])

  // Legacy `beforeRouteLeave`: with unsaved changes an in-app link becomes a full page load (the browser then asks), plus `beforeunload`.
  useBlocker({
    shouldBlockFn: ({ next }) => {
      if (!hasChangesRef.current) return false
      browser.assign(routerBasePath + next.pathname)
      return true
    },
    enableBeforeUnload: () => hasChangesRef.current
  })

  const setDetail = <K extends BatchKey>(key: K, value: BatchDetails[K]) => setBatchDetails((d) => ({ ...d, [key]: value }))
  const setUsage = (key: BatchKey, value: boolean) => setSelectedBatchUsage((u) => ({ ...u, [key]: value }))

  /** Legacy `blurBatchForm`: blur the focused input and take text typed into a chip input but not entered yet. */
  const blurBatchForm = (): BatchDetails => {
    const d = rendered.current
    const pending = (key: 'authors' | 'series' | 'genres' | 'tags' | 'narrators') => pendingChipText(chipRefs[key], d[key], d[key])
    const text = { authors: pending('authors'), series: pending('series'), genres: pending('genres'), tags: pending('tags'), narrators: pending('narrators') }
    blurWithin(mapFormRef.current)
    return {
      ...d,
      authors: applyPendingEntity(d.authors ?? [], filterData.authors ?? [], text.authors) as QueryItem[],
      series: applyPendingString(d.series ?? [], existingSeriesNames, text.series),
      genres: applyPendingString(d.genres ?? [], filterData.genres ?? [], text.genres),
      tags: applyPendingString(d.tags ?? [], filterData.tags ?? [], text.tags),
      narrators: applyPendingString(d.narrators ?? [], filterData.narrators ?? [], text.narrators)
    }
  }

  const resetMapDetails = () => {
    blurBatchForm()
    setBatchDetails(emptyDetails())
    setSelectedBatchUsage(emptyUsage())
  }

  const populateFromExisting = (libraryItemId?: string) => {
    // Pending chip text is left to the chip input's own blur commit (writing it here too would toggle a known item twice).
    blurBatchForm()
    const next: Record<string, unknown> = { ...rendered.current }
    const libraryItemsToMap = libraryItemId ? libraryItems.filter((li) => li.id === libraryItemId) : libraryItems

    for (const key of Object.keys(selectedBatchUsage) as BatchKey[]) {
      if (!selectedBatchUsage[key]) continue
      if (isMapAppend && !appendableKeys.includes(key)) continue

      let existingValues: unknown = undefined
      for (const li of libraryItemsToMap) {
        const metadata = li.media.metadata as unknown as Record<string, unknown>
        if (key === 'tags') {
          const values = (existingValues ??= []) as string[]
          for (const tag of li.media.tags) if (!values.includes(tag)) values.push(tag)
        } else if (key === 'authors') {
          const values = (existingValues ??= []) as QueryItem[]
          for (const entity of (metadata.authors as QueryItem[]) ?? []) if (!values.some((au) => au.id === entity.id)) values.push({ id: entity.id, name: entity.name })
        } else if (key === 'series') {
          const values = (existingValues ??= []) as string[]
          for (const entity of (metadata.series as { name: string }[]) ?? []) if (!values.includes(entity.name)) values.push(entity.name)
        } else if (key === 'genres' || key === 'narrators') {
          const values = (existingValues ??= []) as string[]
          for (const item of (metadata[key] as string[]) ?? []) if (!values.includes(item)) values.push(item)
        } else if (existingValues === undefined) {
          existingValues = metadata[key]
        }
      }
      next[key] = existingValues
    }
    setBatchDetails(next as unknown as BatchDetails)
  }

  const handleItemChange = ({ libraryItemId, hasChanges }: { libraryItemId: string; hasChanges: boolean }) =>
    setItemsWithChanges((ids) => {
      if (!hasChanges) return ids.filter((id) => id !== libraryItemId)
      return ids.includes(libraryItemId) ? ids : [...ids, libraryItemId]
    })

  const mapBatchDetails = () => {
    const details = blurBatchForm()
    const batchMapPayload: Record<string, unknown> = {}
    for (const key of Object.keys(selectedBatchUsage) as BatchKey[]) {
      if (!selectedBatchUsage[key]) continue
      if (isMapAppend && !appendableKeys.includes(key)) continue

      if (key === 'series') {
        // Map string of series to series objects
        batchMapPayload[key] = details.series.map((seItem) => {
          const existingSeries = series.find((se) => se.name.toLowerCase() === seItem.toLowerCase().trim())
          return existingSeries ?? { id: `new-${Math.floor(Math.random() * 10000)}`, name: seItem }
        })
      } else {
        batchMapPayload[key] = details[key]
      }
    }
    for (const li of libraryItems) forms.current.get(li.id)?.mapBatchDetails(batchMapPayload as BookBatchDetails & PodcastBatchDetails, mapDetailsType)
    toast.success(strings.ToastBatchApplyDetailsToItemsSuccess)
  }

  const saveClick = async () => {
    const updates: { id: string; mediaPayload: DetailsResult['updatePayload'] }[] = []
    for (const li of libraryItems) {
      const editForm = forms.current.get(li.id)
      if (!editForm) throw new Error('Invalid edit form ref not found')
      const details = editForm.getDetails()
      if (details.hasChanges) updates.push({ id: li.id, mediaPayload: details.updatePayload })
    }
    if (!updates.length) return void toast.warning(strings.ToastNoUpdatesNecessary)

    console.log('Pushing updates', updates)
    setIsProcessing(true)
    try {
      const data = await api.post<{ updates?: number }>('/api/items/batch/update', updates)
      setIsProcessing(false)
      if (data.updates) {
        hasChangesRef.current = false
        setItemsWithChanges([])
        toast.success(getString('MessageItemsUpdated', [data.updates]))
        void navigate({ to: `/library/${useLibraryStore.getState().currentLibraryId}/bookshelf`, replace: true })
      } else {
        toast.warning(strings.MessageNoUpdatesWereNecessary)
      }
    } catch (error) {
      console.error('failed to batch update', error)
      toast.error(strings.ToastFailedToUpdate)
      setIsProcessing(false)
    }
  }

  const usageBox = (key: BatchKey, label: string) => <Checkbox value={selectedBatchUsage[key]} onChange={(v) => setUsage(key, v)} ariaLabel={label} />
  const boolField = (key: 'explicit' | 'abridged', label: string) => {
    const on = selectedBatchUsage[key]
    return (
      <div className="flex items-center px-4 h-18 w-1/2">
        {usageBox(key, label)}
        <div className="ml-4">
          <Checkbox value={!!batchDetails[key]} onChange={(v) => setDetail(key, v)} label={label} disabled={!on} checkboxBg={!on ? 'bg' : 'primary'} checkColor={!on ? 'gray-600' : 'green-500'} borderColor="gray-600" labelClass={!on ? 'pl-2 text-base text-gray-400 font-semibold' : 'pl-2 text-base font-semibold'} />
        </div>
      </div>
    )
  }
  const textField = (key: 'subtitle' | 'publishedYear' | 'publisher' | 'language', label: string) => (
    <div className="flex items-center px-4 h-18 w-1/2">
      {usageBox(key, label)}
      <TextInputWithLabel value={batchDetails[key]} onChange={(v) => setDetail(key, v)} disabled={!selectedBatchUsage[key]} label={label} trimWhitespace className="mb-5 ml-4" />
    </div>
  )
  const chipField = (key: 'series' | 'genres' | 'tags' | 'narrators', label: string, items: string[]) => (
    <div ref={chipRefs[key]} className="flex items-center px-4 h-18 w-1/2">
      {usageBox(key, label)}
      <MultiSelect value={batchDetails[key] ?? []} onChange={(v) => setDetail(key, v)} disabled={!selectedBatchUsage[key]} label={label} items={items} className="mb-5 ml-4" />
    </div>
  )

  return (
    <div ref={pageRef} id="page-wrapper" className={`page px-6 pt-6 pb-52 overflow-y-auto ${streaming ? 'streaming' : ''}`}>
      <div className="border border-white/10 max-w-7xl mx-auto mb-10 mt-5">
        <div className="flex items-center px-4 py-4 cursor-pointer" onClick={() => setOpenMapOptions((o) => !o)} onMouseDown={(e) => e.preventDefault()} onMouseUp={(e) => e.preventDefault()}>
          <span className="material-symbols text-2xl">{openMapOptions ? 'expand_less' : 'expand_more'}</span>

          <p className="ml-4 text-gray-200 text-lg">{strings.HeaderMapDetails}</p>

          <div className="grow" />

          <div className="w-64 flex">
            {(['overwrite', 'append'] as const).map((type) => (
              <button
                key={type}
                className={`w-32 h-8 ${type === 'overwrite' ? 'rounded-l-md' : 'rounded-r-md'} shadow-md border border-gray-600 ${!(type === 'overwrite' ? isMapOverwrite : isMapAppend) ? 'bg-bg text-white/30' : 'bg-primary'}`}
                onClick={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  setMapDetailsType(type)
                }}
              >
                <p className="text-sm">{type === 'overwrite' ? strings.LabelOverwrite : strings.LabelAppend}</p>
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-hidden">
          {openMapOptions && (
            <div ref={mapFormRef} className="flex flex-wrap">
              {!isPodcastLibrary && !isMapAppend && textField('subtitle', strings.LabelSubtitle)}
              {!isPodcastLibrary && (
                <div ref={chipRefs.authors} className="flex items-center px-4 h-18 w-1/2">
                  {usageBox('authors', strings.LabelAuthors)}
                  {/* Authors filter only contains authors in this library, uses filter data */}
                  <MultiSelectQueryInput value={batchDetails.authors ?? []} onChange={(v) => setDetail('authors', v)} disabled={!selectedBatchUsage.authors} label={strings.LabelAuthors} filterKey="authors" className="mb-5 ml-4" />
                </div>
              )}
              {!isPodcastLibrary && !isMapAppend && textField('publishedYear', strings.LabelPublishYear)}
              {!isPodcastLibrary && chipField('series', strings.LabelSeries, existingSeriesNames)}
              {chipField('genres', strings.LabelGenres, filterData.genres ?? [])}
              {chipField('tags', strings.LabelTags, filterData.tags ?? [])}
              {!isPodcastLibrary && chipField('narrators', strings.LabelNarrators, filterData.narrators ?? [])}
              {!isPodcastLibrary && !isMapAppend && textField('publisher', strings.LabelPublisher)}
              {!isMapAppend && textField('language', strings.LabelLanguage)}
              {!isMapAppend && boolField('explicit', strings.LabelExplicit)}
              {!isPodcastLibrary && !isMapAppend && boolField('abridged', strings.LabelAbridged)}

              <div className="w-full flex items-center p-4 space-x-2">
                <Btn
                  small
                  onClick={(e) => {
                    e.stopPropagation()
                    resetMapDetails()
                  }}
                >
                  {strings.ButtonReset}
                </Btn>
                <Tooltip direction="bottom" text={strings.MessageBatchEditPopulateMapDetailsAllHelp}>
                  <Btn
                    small
                    disabled={!hasSelectedBatchUsage}
                    onClick={(e) => {
                      e.stopPropagation()
                      populateFromExisting()
                    }}
                  >
                    {strings.ButtonBatchEditPopulateFromExisting}
                  </Btn>
                </Tooltip>
                <div className="grow" />
                <Btn color="bg-success" disabled={!hasSelectedBatchUsage} paddingX={8} small loading={isProcessing} onClick={mapBatchDetails}>
                  {strings.ButtonApply}
                </Btn>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-center flex-wrap">
        {libraryItems.map((libraryItem: LibraryItem) => (
          <div key={libraryItem.id} className="w-full max-w-3xl border border-black-300 p-6 -ml-px -mt-px">
            <div className="flex items-center justify-end">
              <Tooltip direction="bottom" text={strings.MessageBatchEditPopulateMapDetailsItemHelp}>
                <Btn small disabled={!hasSelectedBatchUsage} onClick={() => populateFromExisting(libraryItem.id)}>
                  {strings.ButtonBatchEditPopulateMapDetails}
                </Btn>
              </Tooltip>
            </div>
            {libraryItem.mediaType === 'book' ? (
              <BookDetailsEdit
                ref={(h) => {
                  if (h) forms.current.set(libraryItem.id, h)
                  else forms.current.delete(libraryItem.id)
                }}
                libraryItem={libraryItem}
                onChange={handleItemChange}
              />
            ) : (
              <PodcastDetailsEdit
                ref={(h) => {
                  if (h) forms.current.set(libraryItem.id, h)
                  else forms.current.delete(libraryItem.id)
                }}
                libraryItem={libraryItem}
                onChange={handleItemChange}
              />
            )}
          </div>
        ))}
      </div>
      {isProcessing && (
        <div className="fixed top-0 left-0 z-50 w-full h-full flex items-center justify-center bg-black/60">
          <LoadingIndicator />
        </div>
      )}

      <div className={`${isScrollable ? 'fixed left-0 box-shadow-lg-up bg-primary' : ''} w-full h-20 px-4 flex items-center border-t border-bg z-40`} style={{ bottom: streaming ? '165px' : '0px' }}>
        <div className="grow" />
        <Btn
          color="bg-success"
          paddingX={8}
          className="text-lg"
          loading={isProcessing}
          disabled={!hasChanges}
          onClick={(e) => {
            e.preventDefault()
            void saveClick()
          }}
        >
          {strings.ButtonSave}
        </Btn>
      </div>
    </div>
  )
}
