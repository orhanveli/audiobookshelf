import { bus } from '@/lib/bus'
import { useStrings } from '@/lib/i18n'
import { usePlayerStore } from '@/stores/player'
import { Checkbox } from '../../ui/Checkbox'
import { Modal } from '../Modal'
import { QueueItemRow } from './QueueItemRow'

export interface QueueItemsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Legacy `modals/player/QueueItemsModal.vue`: the player queue with auto play. */
export function QueueItemsModal({ open, onOpenChange }: QueueItemsModalProps) {
  const strings = useStrings()
  const playerQueueItems = usePlayerStore((s) => s.queueItems)
  const playerQueueAutoPlay = usePlayerStore((s) => s.queueAutoPlay)

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="queue-items"
      title={strings.HeaderPlayerQueue}
      width={800}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.HeaderPlayerQueue}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden py-4" style={{ maxHeight: '80vh' }}>
        {open && (
          <div className="w-full h-full">
            <div className="pb-4 px-4 flex items-center">
              <p className="text-base text-gray-200">{strings.HeaderPlayerQueue}</p>
              <p className="text-base text-gray-400 px-4">{playerQueueItems.length} Items</p>
              <div className="grow" />
              <Checkbox value={playerQueueAutoPlay} onChange={(v) => usePlayerStore.getState().setQueueAutoPlay(v)} label="Auto Play" medium checkboxBg="primary" borderColor="gray-600" labelClass="pl-2 mb-px" />
            </div>
            {playerQueueItems.map((item, index) => (
              <QueueItemRow
                key={index}
                item={item}
                index={index}
                onPlay={() => {
                  bus.emit('play-queue-item', { index })
                  onOpenChange(false)
                }}
                onRemove={(i) => usePlayerStore.getState().removeItemFromQueue(i)}
              />
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
