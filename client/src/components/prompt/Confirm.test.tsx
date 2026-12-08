import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { useUiStore, type ConfirmOptions } from '@/stores/ui'
import { Confirm } from './Confirm'

// This component needs neither the router nor Query, so it renders synchronously.
const renderWithProviders = (ui: Parameters<typeof render>[0]) => ({ ...render(ui), user: userEvent.setup() })

function show(o: Partial<ConfirmOptions> & { callback: ConfirmOptions['callback'] }) {
  act(() => useUiStore.getState().showConfirm({ message: 'Delete it?', type: 'yesNo', ...o }))
}

describe('Confirm', () => {
  it('renders nothing until showConfirm is called', () => {
    renderWithProviders(<Confirm />)
    expect(screen.queryByText('Delete it?')).not.toBeInTheDocument()
  })

  it('Yes calls callback(true, false) and closes', async () => {
    const callback = vi.fn()
    const { user } = renderWithProviders(<Confirm />)
    show({ callback, checkboxLabel: 'Also delete files' })
    expect(screen.getByText('Delete it?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Yes' }))
    expect(callback).toHaveBeenCalledWith(true, false)
    expect(useUiStore.getState().confirm).toBeNull()
    expect(screen.queryByText('Delete it?')).not.toBeInTheDocument()
  })

  it('ticking the checkbox then Yes calls callback(true, true)', async () => {
    const callback = vi.fn()
    const { user } = renderWithProviders(<Confirm />)
    show({ callback, checkboxLabel: 'Also delete files' })
    await user.click(screen.getByText('Also delete files'))
    await user.click(screen.getByRole('button', { name: 'Yes' }))
    expect(callback).toHaveBeenCalledWith(true, true)
  })

  it('starts the checkbox from checkboxDefaultValue', async () => {
    const callback = vi.fn()
    const { user } = renderWithProviders(<Confirm />)
    show({ callback, checkboxLabel: 'Hard delete', checkboxDefaultValue: true })
    await user.click(screen.getByRole('button', { name: 'Yes' }))
    expect(callback).toHaveBeenCalledWith(true, true)
  })

  it('Cancel calls callback(false)', async () => {
    const callback = vi.fn()
    const { user } = renderWithProviders(<Confirm />)
    show({ callback })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(callback).toHaveBeenCalledWith(false)
    expect(useUiStore.getState().confirm).toBeNull()
  })

  it('uses yesButtonText and yesButtonColor', () => {
    renderWithProviders(<Confirm />)
    show({ callback: () => {}, yesButtonText: 'Remove', yesButtonColor: 'error' })
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveClass('bg-error')
  })

  it('without type yesNo shows only Ok, which confirms', async () => {
    const callback = vi.fn()
    const { user } = renderWithProviders(<Confirm />)
    act(() => useUiStore.getState().showConfirm({ message: 'Done', callback }))
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ok' }))
    expect(callback).toHaveBeenCalledWith(true, false)
  })

  it('an outside click calls callback(false) unless persistent', () => {
    const callback = vi.fn()
    renderWithProviders(<Confirm />)
    show({ callback, persistent: true })
    fireEvent.mouseDown(document.querySelector('.modal-bg')!)
    fireEvent.click(document.querySelector('.modal-bg')!)
    expect(callback).not.toHaveBeenCalled()
    act(() => useUiStore.getState().closeConfirm())
    show({ callback })
    fireEvent.click(document.querySelector('.modal-bg')!)
    expect(callback).toHaveBeenCalledWith(false)
  })

  it('renders markup only with allowHtml, and only <br> and <code>', () => {
    renderWithProviders(<Confirm />)
    show({ callback: () => {}, message: 'a<br>b <code>x</code> <b>bold</b>' })
    expect(document.querySelector('[data-confirm-prompt-message]')!.innerHTML).toBe('a&lt;br&gt;b &lt;code&gt;x&lt;/code&gt; &lt;b&gt;bold&lt;/b&gt;')
    act(() => useUiStore.getState().closeConfirm())
    show({ callback: () => {}, message: 'a<br>b <code>x</code> <b>bold</b>', allowHtml: true })
    expect(document.querySelector('[data-confirm-prompt-message]')!.innerHTML).toBe('a<br>b <code>x</code> &lt;b&gt;bold&lt;/b&gt;')
  })
})
