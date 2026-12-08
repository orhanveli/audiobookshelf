import { Modal } from './Modal'

export interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  items: { text: string; value: string }[]
  selected?: string
  onAction: (value: string) => void
}

/** Legacy `modals/Dialog.vue`: a full-height list of actions (mobile item menu). */
export function Dialog({ open, onOpenChange, title, items, selected, onAction }: DialogProps) {
  return (
    <Modal
      name="dialog"
      title={title}
      open={open}
      onOpenChange={onOpenChange}
      width={300}
      height="100%"
      outerContent={
        title ? (
          <div className="absolute top-7 left-4 z-40" style={{ maxWidth: '80%' }}>
            <p className="text-white text-lg truncate">{title}</p>
          </div>
        ) : null
      }
    >
      <div className="w-full h-full overflow-hidden absolute top-0 left-0 flex items-center justify-center" onClick={() => onOpenChange(false)}>
        <div className="w-full overflow-x-hidden overflow-y-auto bg-primary rounded-lg border border-white/20" style={{ maxHeight: '75%' }} onClick={(e) => e.stopPropagation()}>
          <ul className="h-full w-full" role="listbox" aria-labelledby="listbox-label">
            {items.map((item) => (
              <li key={item.value} className={`text-gray-50 select-none relative py-4 cursor-pointer hover:bg-black-400 ${selected === item.value ? 'bg-success/10' : ''}`} role="option" aria-selected={selected === item.value} onClick={() => onAction(item.value)}>
                <div className="relative flex items-center px-3">
                  <p className="font-normal block truncate text-base text-white/80">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  )
}
