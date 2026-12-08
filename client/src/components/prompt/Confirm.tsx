import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useStrings } from '@/lib/i18n'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { Checkbox } from '../ui/Checkbox'
import { Dialog, DialogContent, DialogTitle } from '../ui/shadcn/dialog'
import './Confirm.css'

const escapeHtml = (value: string) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Legacy `prompt/Confirm.vue`: renders `useUiStore().confirm` (`showConfirm(options)`). */
export function Confirm() {
  const strings = useStrings()
  const options = useUiStore((s) => s.confirm)
  const closeConfirm = useUiStore((s) => s.closeConfirm)
  const [checkboxValue, setCheckboxValue] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (options) setCheckboxValue(!!options.checkboxDefaultValue)
  }, [options])

  if (!options) return null
  const { message = '', callback, checkboxLabel, persistent, allowHtml } = options
  const isYesNo = options.type === 'yesNo'
  const yesButtonText = options.yesButtonText || strings.ButtonYes
  const yesButtonColor = options.yesButtonColor || 'success'

  const nevermind = () => {
    callback?.(false)
    closeConfirm()
  }
  const confirm = () => {
    callback?.(true, checkboxValue)
    closeConfirm()
  }
  const clickedOutside = (e: MouseEvent) => {
    if (contentRef.current?.contains(e.target as Node)) return
    e.stopPropagation()
    e.preventDefault()
    if (persistent) return
    nevermind()
  }

  return (
    <Dialog open modal={false}>
      <DialogContent aria-modal="true" className="modal modal-bg w-full h-full fixed top-0 left-0 bg-primary/75 flex items-center justify-center z-60" onEscapeKeyDown={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()} onClick={clickedOutside}>
        <div className="absolute top-0 left-0 right-0 w-full h-36 bg-linear-to-t from-transparent via-black-500 to-black-700 opacity-90 pointer-events-none" />
        <div ref={contentRef} className="modal-content-zoom relative text-white" style={{ height: 'unset', width: '500px' }}>
          <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300">
            {/* The message is the dialog title; Radix owns its id, so the legacy #confirm-prompt-message hook is a data attribute. */}
            <DialogTitle asChild>
              {allowHtml ? (
                <p
                  data-confirm-prompt-message=""
                  className="text-lg mb-6 mt-2 px-1"
                  dangerouslySetInnerHTML={{
                    __html: escapeHtml(message)
                      .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
                      .replace(/&lt;code&gt;/gi, '<code>')
                      .replace(/&lt;\/code&gt;/gi, '</code>')
                  }}
                />
              ) : (
                <p data-confirm-prompt-message="" className="text-lg mb-6 mt-2 px-1">
                  {message}
                </p>
              )}
            </DialogTitle>

            {checkboxLabel && <Checkbox value={checkboxValue} onChange={setCheckboxValue} checkboxBg="bg" label={checkboxLabel} labelClass="pl-2 text-base" className="mb-6 px-1" />}

            <div className="flex px-1 items-center">
              {isYesNo && (
                <Btn color="bg-primary" onClick={nevermind}>
                  {strings.ButtonCancel}
                </Btn>
              )}
              <div className="grow" />
              {isYesNo ? (
                <Btn color={`bg-${yesButtonColor}`} onClick={confirm}>
                  {yesButtonText}
                </Btn>
              ) : (
                <Btn color="bg-primary" onClick={confirm}>
                  {strings.ButtonOk}
                </Btn>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
