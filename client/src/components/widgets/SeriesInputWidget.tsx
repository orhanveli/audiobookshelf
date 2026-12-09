import { useState } from 'react'
import type { SeriesItem } from '@/api/types/item-edit'
import { useFilterData } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { EditSeriesInputInnerModal } from '../modals/EditSeriesInputInnerModal'
import { MultiSelectQueryInput, type QueryItem } from '../ui/MultiSelectQueryInput'

export interface SeriesInputWidgetProps {
  value: SeriesItem[]
  /** Gets the list with `displayName` on every item, like legacy's `seriesItems` setter. */
  onChange: (value: SeriesItem[]) => void
  disabled?: boolean
}

const displayName = (se: { name: string; sequence?: string | null }) => (se.sequence ? `${se.name} #${se.sequence}` : se.name)

/** Legacy `widgets/SeriesInputWidget.vue`: series chips edited through the inner modal. */
export function SeriesInputWidget({ value, onChange, disabled }: SeriesInputWidgetProps) {
  const strings = useStrings()
  const series = useFilterData().series ?? []
  const [selectedSeries, setSelectedSeries] = useState<SeriesItem | null>(null)
  const [originalSeriesSequence, setOriginalSeriesSequence] = useState<string | null | undefined>(null)
  const [showSeriesForm, setShowSeriesForm] = useState(false)

  const seriesItems: SeriesItem[] = (value || []).map((se) => ({ displayName: displayName(se), ...se }))
  // Only show series names not already selected
  const alreadySelectedSeriesIds = (value || []).map((se) => se.id)
  const existingSeriesNames = series.filter((se) => !alreadySelectedSeriesIds.includes(se.id)).map((se) => se.name)

  const editSeriesItem = (item: QueryItem) => {
    const found = seriesItems.find((se) => se.id === item.id)
    if (!found) return
    setSelectedSeries({ ...found })
    setOriginalSeriesSequence(found.sequence)
    setShowSeriesForm(true)
  }

  const addNewSeries = () => {
    setSelectedSeries({ id: `new-${Date.now()}`, name: '', sequence: '' })
    setOriginalSeriesSequence(null)
    setShowSeriesForm(true)
  }

  const submitSeriesForm = (submitted: SeriesItem) => {
    if (!submitted.name) {
      toast.error('Must enter a series')
      return
    }
    const selected = { ...submitted }
    const existingSeriesIndex = seriesItems.findIndex((se) => se.id === selected.id)
    const existingSeriesSameName = seriesItems.findIndex((se) => se.name.toLowerCase() === selected.name.toLowerCase())
    if (existingSeriesSameName >= 0 && existingSeriesIndex < 0) {
      console.error('Attempt to add duplicate series')
      toast.error(strings.ToastSeriesSubmitFailedSameName)
      return
    }
    const seriesSameName = series.find((se) => se.name.toLowerCase() === selected.name.toLowerCase())
    if (existingSeriesIndex < 0 && seriesSameName) selected.id = seriesSameName.id
    selected.displayName = displayName(selected)

    const seriesCopy = seriesItems.map((v) => ({ ...v }))
    if (existingSeriesIndex >= 0) seriesCopy.splice(existingSeriesIndex, 1, selected)
    else seriesCopy.push(selected)
    onChange(seriesCopy)
    setShowSeriesForm(false)
  }

  return (
    <div>
      <MultiSelectQueryInput value={seriesItems} onChange={(v) => onChange(v as SeriesItem[])} filterKey="series" textKey="displayName" label={strings.LabelSeries} disabled={disabled} readonly showEdit onEdit={editSeriesItem} onAdd={addNewSeries} />
      <EditSeriesInputInnerModal open={showSeriesForm} onOpenChange={setShowSeriesForm} selectedSeries={selectedSeries} onSelectedSeriesChange={setSelectedSeries} existingSeriesNames={existingSeriesNames} originalSeriesSequence={originalSeriesSequence} onSubmit={submitSeriesForm} />
    </div>
  )
}
