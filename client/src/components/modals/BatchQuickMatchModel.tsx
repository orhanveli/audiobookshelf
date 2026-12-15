import { useEffect, useRef, useState } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { useSearchProviders } from '@/api/search-providers'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { Dropdown } from '../ui/Dropdown'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { Tooltip } from '../ui/Tooltip'
import { Modal } from './Modal'

/** Legacy `components/modals/BatchQuickMatchModel.vue`. Mounted once by GlobalModals; reads its state from the stores. */
export function BatchQuickMatchModel() {
  const strings = useStrings()
  const show = useUiStore((s) => !!s.modals.batchQuickMatch)
  const selectedBookIds = useUiStore((s) => s.selectedMediaItems).map((i) => i.id)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const libraryProvider = useCurrentLibrary()?.provider || 'google'
  // Legacy reads an undefined `isPodcast`, so the book providers are always listed (kept)
  const providers = useSearchProviders().data?.books ?? []
  const [processing, setProcessing] = useState(false)
  const [options, setOptions] = useState<{ provider?: string; overrideDetails: boolean; overrideCover: boolean }>({ provider: undefined, overrideDetails: true, overrideCover: true })
  const lastUsedLibrary = useRef<string | null>(null)
  const title = getString('MessageItemsSelected', [selectedBookIds.length])

  // Legacy `init` on open: the provider defaults to the library's until the dialog is used in another library
  useEffect(() => {
    if (!show) return
    if (!options.provider || lastUsedLibrary.current !== currentLibraryId) {
      lastUsedLibrary.current = currentLibraryId
      setOptions((o) => ({ ...o, provider: libraryProvider }))
    }
    // Only on open, like the legacy `show` watcher
  }, [show])

  const close = () => useUiStore.getState().closeGlobalModal('batchQuickMatch')

  const doBatchQuickMatch = () => {
    if (!selectedBookIds.length || processing) return
    setProcessing(true)
    useUiStore.getState().setProcessingBatch(true)
    api
      .post('/api/items/batch/quickmatch', { options, libraryItemIds: selectedBookIds })
      .then(() => toast.info(getString('ToastBatchQuickMatchStarted', [selectedBookIds.length])))
      .catch((error: unknown) => {
        toast.error(strings.ToastBatchQuickMatchFailed)
        console.error('Failed to batch quick match', error)
      })
      .finally(() => {
        setProcessing(false)
        useUiStore.getState().setProcessingBatch(false)
        close()
      })
  }

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="batchQuickMatch"
      title={title}
      processing={processing}
      width={500}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        {show && (
          <div className="w-full h-full py-4">
            <div className="w-full overflow-y-auto overflow-x-hidden max-h-96">
              <div className="flex px-8 items-center py-2">
                <p className="pr-4">{strings.LabelProvider}</p>
                <Dropdown value={options.provider} onChange={(provider) => setOptions((o) => ({ ...o, provider }))} items={providers} small />
              </div>
              <p className="text-base px-8 py-2">{strings.MessageBatchQuickMatchDescription}</p>
              <div className="flex px-8 items-end py-2">
                <ToggleSwitch value={options.overrideCover} onChange={(overrideCover) => setOptions((o) => ({ ...o, overrideCover }))} />
                <Tooltip html text={strings.LabelUpdateCoverHelp}>
                  <p className="pl-4">
                    {strings.LabelUpdateCover} <span className="material-symbols icon-text">info</span>
                  </p>
                </Tooltip>
              </div>
              <div className="flex px-8 items-end py-2">
                <ToggleSwitch value={options.overrideDetails} onChange={(overrideDetails) => setOptions((o) => ({ ...o, overrideDetails }))} />
                <Tooltip html text={strings.LabelUpdateDetailsHelp}>
                  <p className="pl-4">
                    {strings.LabelUpdateDetails} <span className="material-symbols icon-text">info</span>
                  </p>
                </Tooltip>
              </div>
              <div className="mt-4 pt-4 text-white/80 border-t border-white/5">
                <div className="flex items-center px-4">
                  <Btn type="button" onClick={close}>
                    {strings.ButtonCancel}
                  </Btn>
                  <div className="grow" />
                  <Btn color="bg-success" onClick={doBatchQuickMatch}>
                    {strings.ButtonSubmit}
                  </Btn>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
