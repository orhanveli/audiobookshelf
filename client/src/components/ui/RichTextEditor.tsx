import Trix, { type TrixAttachmentEvent, type TrixEditorElement } from 'trix'
import { createElement, useEffect, useId, useImperativeHandle, useRef, type Ref } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { enableBreakParagraphOnReturn, type TrixGlobal } from '@/lib/trix-config'
import '@/styles/trix.css'

enableBreakParagraphOnReturn(Trix as TrixGlobal)

export interface RichTextEditorProps {
  value: string | null | undefined
  onChange: (html: string) => void
  label?: string
  disabled?: boolean
  placeholder?: string
  /** Legacy `blur()` through `$refs`. */
  ref?: Ref<{ blur(): void }>
}

/** Legacy `ui/RichTextEditor.vue` on `ui/VueTrix.vue`: a trix editor writing HTML with `<p>` blocks; files and images are refused. */
export function RichTextEditor({ value, onChange, label, disabled = false, placeholder = '', ref }: RichTextEditorProps) {
  const strings = useStrings()
  const id = useId().replace(/:/g, '')
  const toolbarId = `trix-toolbar-${id}`
  const inputId = `trix-input-${id}`
  const trixRef = useRef<TrixEditorElement>(null)
  const isActive = useRef(false)
  const latest = useRef({ value, onChange })
  latest.current = { value, onChange }

  useImperativeHandle(ref, () => ({ blur: () => trixRef.current?.blur() }))

  // Trix events, bound once; the handlers read the latest props through `latest`.
  useEffect(() => {
    const el = trixRef.current
    if (!el) return
    const onTrixChange = () => latest.current.onChange(el.value)
    const onFocus = () => (isActive.current = true)
    const onBlur = () => (isActive.current = false)
    // Prevent pasting in images/any files from the browser
    const onAttachmentAdd = (e: Event) => (e as TrixAttachmentEvent).attachment.remove()
    const onFileAccept = (e: Event) => e.preventDefault()
    const listeners: [string, (e: Event) => void][] = [
      ['trix-change', onTrixChange],
      ['trix-focus', onFocus],
      ['trix-blur', onBlur],
      ['trix-attachment-add', onAttachmentAdd],
      ['trix-file-accept', onFileAccept]
    ]
    listeners.forEach(([name, fn]) => el.addEventListener(name, fn))
    return () => listeners.forEach(([name, fn]) => el.removeEventListener(name, fn))
  }, [])

  // Legacy `handleInitialContentChange`: an outside change reloads the editor unless the user is typing in it.
  useEffect(() => {
    const el = trixRef.current
    const content = value ?? ''
    if (!el?.editor || isActive.current || el.value === content) return
    el.editor.loadHTML(content)
  }, [value])

  // Legacy `decorateDisabledEditor`.
  useEffect(() => {
    const el = trixRef.current
    if (!el) return
    el.setAttribute('contenteditable', String(!disabled))
    el.style.pointerEvents = disabled ? 'none' : 'unset'
    el.style.backgroundColor = disabled ? '#444' : ''
    el.style.color = disabled ? '#bbb' : ''
  }, [disabled])

  return (
    <div className="default-style">
      {label && (
        <p className={cn('px-1 text-sm font-semibold', disabled && 'text-gray-400')} style={{ marginTop: 0, marginBottom: '0.125em' }}>
          {label}
        </p>
      )}
      <div>
        {createElement(
          'trix-toolbar',
          { id: toolbarId },
          <div className="trix-button-row" style={{ display: disabled ? 'none' : undefined }}>
            <span className="trix-button-group trix-button-group--text-tools" data-trix-button-group="text-tools">
              <button type="button" className="trix-button trix-button--icon trix-button--icon-bold" data-trix-attribute="bold" data-trix-key="b" title={strings.LabelFontBold} tabIndex={-1}>
                {strings.LabelFontBold}
              </button>
              <button type="button" className="trix-button trix-button--icon trix-button--icon-italic" data-trix-attribute="italic" data-trix-key="i" title={strings.LabelFontItalic} tabIndex={-1}>
                {strings.LabelFontItalic}
              </button>
              <button type="button" className="trix-button trix-button--icon trix-button--icon-strike" data-trix-attribute="strike" title={strings.LabelFontStrikethrough} tabIndex={-1}>
                {strings.LabelFontStrikethrough}
              </button>
              <button type="button" className="trix-button trix-button--icon trix-button--icon-link" data-trix-attribute="href" data-trix-action="link" data-trix-key="k" title={strings.LabelTextEditorLink} tabIndex={-1}>
                {strings.LabelTextEditorLink}
              </button>
            </span>
            <span className="trix-button-group trix-button-group--block-tools" data-trix-button-group="block-tools">
              <button type="button" className="trix-button trix-button--icon trix-button--icon-bullet-list" data-trix-attribute="bullet" title={strings.LabelTextEditorBulletedList} tabIndex={-1}>
                {strings.LabelTextEditorBulletedList}
              </button>
              <button type="button" className="trix-button trix-button--icon trix-button--icon-number-list" data-trix-attribute="number" title={strings.LabelTextEditorNumberedList} tabIndex={-1}>
                {strings.LabelTextEditorNumberedList}
              </button>
            </span>
            <span className="trix-button-group-spacer" />
            <span className="trix-button-group trix-button-group--history-tools" data-trix-button-group="history-tools">
              <button type="button" className="trix-button trix-button--icon trix-button--icon-undo" data-trix-action="undo" data-trix-key="z" title={strings.LabelUndo} tabIndex={-1}>
                {strings.LabelUndo}
              </button>
              <button type="button" className="trix-button trix-button--icon trix-button--icon-redo" data-trix-action="redo" data-trix-key="shift+z" title={strings.LabelRedo} tabIndex={-1}>
                {strings.LabelRedo}
              </button>
            </span>
          </div>,
          <div className="trix-dialogs" data-trix-dialogs="">
            <div className="trix-dialog trix-dialog--link" data-trix-dialog="href" data-trix-dialog-attribute="href">
              <div className="trix-dialog__link-fields">
                <input type="url" name="href" className="trix-input trix-input--dialog" placeholder="" aria-label="URL" required data-trix-input="" />
                <div className="trix-button-group">
                  <input type="button" className="trix-button trix-button--dialog" value={strings.LabelTextEditorLink} data-trix-method="setAttribute" />
                  <input type="button" className="trix-button trix-button--dialog" value={strings.LabelTextEditorUnlink} data-trix-method="removeAttribute" />
                </div>
              </div>
            </div>
          </div>
        )}
        {createElement('trix-editor', { ref: trixRef, toolbar: toolbarId, input: inputId, placeholder, className: 'trix-content', 'aria-label': label })}
        {/* Trix reads its starting content from this input; it writes the input itself from then on. */}
        <input type="hidden" name="content" id={inputId} defaultValue={value ?? ''} />
      </div>
    </div>
  )
}
