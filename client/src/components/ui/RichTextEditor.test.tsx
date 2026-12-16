import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { RichTextEditor } from './RichTextEditor'

describe('RichTextEditor', () => {
  it('renders the legacy toolbar and seeds trix from the hidden input', async () => {
    renderWithProviders(<RichTextEditor label="Description" value="<p>Hello</p>" onChange={() => {}} />)
    expect(await screen.findByText('Description')).toBeInTheDocument()
    for (const name of ['Bold', 'Italic', 'Strikethrough', 'Link', 'Bulleted list', 'Numbered list', 'Undo', 'Redo']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    const editor = document.querySelector('trix-editor')!
    const input = document.getElementById(editor.getAttribute('input')!) as HTMLInputElement
    expect(input.value).toBe('<p>Hello</p>')
    expect(editor.getAttribute('toolbar')).toBe(document.querySelector('trix-toolbar')!.id)
  })

  it('emits the editor value on trix-change', async () => {
    const onChange = vi.fn()
    renderWithProviders(<RichTextEditor value="" onChange={onChange} />)
    await waitFor(() => expect(document.querySelector('trix-editor')).not.toBeNull())
    const editor = document.querySelector('trix-editor') as HTMLElement & { value: string }
    Object.defineProperty(editor, 'value', { value: '<p>typed</p>', configurable: true })
    editor.dispatchEvent(new Event('trix-change'))
    expect(onChange).toHaveBeenCalledWith('<p>typed</p>')
  })

  it('disabled hides the toolbar buttons and locks the editor like legacy', async () => {
    renderWithProviders(<RichTextEditor label="D" value="" disabled onChange={() => {}} />)
    await screen.findByText('D')
    expect(screen.getByText('D')).toHaveClass('text-gray-400')
    const editor = document.querySelector('trix-editor') as HTMLElement
    expect(editor.getAttribute('contenteditable')).toBe('false')
    expect(editor.style.pointerEvents).toBe('none')
    expect(document.querySelector('.trix-button-row')).toHaveStyle({ display: 'none' })
  })

  it('removes pasted attachments', async () => {
    renderWithProviders(<RichTextEditor value="" onChange={() => {}} />)
    await waitFor(() => expect(document.querySelector('trix-editor')).not.toBeNull())
    const remove = vi.fn()
    const e = Object.assign(new Event('trix-attachment-add'), { attachment: { remove } })
    document.querySelector('trix-editor')!.dispatchEvent(e)
    expect(remove).toHaveBeenCalled()
  })
})
