import { useStrings } from '@/lib/i18n'
import { useUiStore } from '@/stores/ui'
import { Modal } from './Modal'

/** Legacy `components/modals/RawCoverPreviewModal.vue`: the full-size cover; a click anywhere closes it. Mounted once by GlobalModals. */
export function RawCoverPreviewModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.rawCover)
  const close = () => useUiStore.getState().closeGlobalModal('rawCover')
  return (
    <Modal open={!!slot} onOpenChange={(open) => !open && close()} name="cover" ariaLabel={strings.LabelCover} width="90%" height="90%" contentMarginTop={0}>
      <div className="w-full h-full" onClick={close}>
        <img loading="lazy" src={slot?.url} className="w-full h-full z-10 object-scale-down" />
      </div>
    </Modal>
  )
}
