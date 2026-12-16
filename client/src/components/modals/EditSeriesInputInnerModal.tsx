import { useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import type { SeriesItem } from '@/api/types/item-edit'
import { bus } from '@/lib/bus'
import { useStrings } from '@/lib/i18n'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { InputDropdown } from '../ui/InputDropdown'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'

export interface EditSeriesInputInnerModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedSeries: SeriesItem | null
  /** Takes an updater: the name commits 50 ms after its blur and must not overwrite a sequence typed meanwhile. */
  onSelectedSeriesChange: Dispatch<SetStateAction<SeriesItem | null>>
  existingSeriesNames: string[]
  originalSeriesSequence: string | null | undefined
  /** Legacy `@submit`; gets the series with the name as typed (legacy `blur()` committed the name input first). */
  onSubmit: (series: SeriesItem) => void
}

const MODAL_NAME = 'edit-series-input-inner-modal'

/** Legacy `modals/EditSeriesInputInnerModal.vue`: an overlay on `body` (z-index 61) over the open modal. */
export function EditSeriesInputInnerModal({ open, onOpenChange, selectedSeries, onSelectedSeriesChange, existingSeriesNames, originalSeriesSequence, onSubmit }: EditSeriesInputInnerModalProps) {
  const strings = useStrings()
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const nameWrapper = useRef<HTMLDivElement>(null)
  const sequenceInput = useRef<HTMLInputElement>(null)
  const isNewSeries = !!selectedSeries?.id?.startsWith('new')

  useEffect(() => {
    if (!open) return
    setError(null)
    const { pushModal, popModal } = useUiStore.getState()
    pushModal(MODAL_NAME) // legacy `setInnerModalOpen`
    const off = bus.on('modal-hotkey', (action) => {
      if (action === 'Escape') onOpenChange(false)
    })
    const timer = setTimeout(() => setShown(true), 10)
    // Legacy `setInputFocus`: the name of a new series, else the sequence.
    if (isNewSeries) nameWrapper.current?.querySelector('input')?.focus()
    else sequenceInput.current?.focus()
    return () => {
      clearTimeout(timer)
      setShown(false)
      popModal(MODAL_NAME)
      off()
    }
    // Runs per open, like legacy `setShow`.
  }, [open])

  if (!open) return null

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!selectedSeries) return
    setError(null)
    // Legacy `newSeriesSelect.blur()` committed the typed name (trimmed) before submitting.
    const typed = nameWrapper.current?.querySelector('input')?.value
    const name = typed !== undefined && typed !== (selectedSeries.name ?? '') ? typed.trim() : selectedSeries.name
    const series = { ...selectedSeries, name }
    if (name !== selectedSeries.name) onSelectedSeriesChange(series)
    const sequence = series.sequence ?? ''
    if (series.sequence !== originalSeriesSequence && sequence.includes(' ')) {
      setError(strings.MessageSeriesSequenceCannotContainSpaces)
      return
    }
    onSubmit(series)
  }

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={strings.LabelSeries} className="absolute top-0 left-0 w-full h-full bg-black/50 rounded-lg flex items-center justify-center" style={{ zIndex: 61, opacity: 1 }} onClick={() => onOpenChange(false)}>
      <button type="button" className="absolute top-3 right-3 md:top-5 md:right-5 h-8 w-8 md:h-12 md:w-12 flex items-center justify-center cursor-pointer text-white hover:text-gray-300" aria-label="Close modal">
        <span className="material-symbols text-2xl md:text-4xl">close</span>
      </button>
      <div className="text-white" style={{ transform: shown ? 'scale(1)' : 'scale(0)', transition: 'transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)' }}>
        {selectedSeries && (
          <form onSubmit={submit}>
            <div className="bg-bg rounded-lg px-2 py-6 sm:p-6 md:p-8" onClick={(e) => e.stopPropagation()}>
              <div className="flex">
                <div ref={nameWrapper} className="grow p-1 min-w-48 sm:min-w-64 md:min-w-80">
                  <InputDropdown
                    value={selectedSeries.name}
                    items={existingSeriesNames}
                    disabled={!isNewSeries}
                    label={strings.LabelSeriesName}
                    onChange={(name) => {
                      onSelectedSeriesChange((s) => s && { ...s, name: name ?? '' })
                      sequenceInput.current?.focus() // legacy `seriesNameInputHandler`
                    }}
                  />
                </div>
                <div className="w-24 sm:w-28 md:w-40 p-1">
                  <TextInputWithLabel ref={sequenceInput} value={selectedSeries.sequence} label={strings.LabelSequence} onChange={(sequence) => onSelectedSeriesChange((s) => s && { ...s, sequence })} />
                </div>
              </div>
              {error && <div className="text-error text-sm mt-2 p-1">{error}</div>}
              <div className="flex justify-end mt-2 p-1">
                <Btn type="submit">{strings.ButtonSubmit}</Btn>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  )
}
