import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useUiStore } from '@/stores/ui'
import { Modal } from './Modal'

type Props = Partial<Parameters<typeof Modal>[0]>

function Harness({ onChange, ...props }: Props & { onChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(true)
  return (
    <Modal
      name="test-modal"
      {...props}
      open={open}
      onOpenChange={(v) => {
        onChange?.(v)
        setOpen(v)
      }}
    >
      <div className="bg-bg p-4">modal body</div>
    </Modal>
  )
}

// These components need neither the router nor Query, so they render synchronously.
const renderWithProviders = (ui: Parameters<typeof render>[0]) => ({ ...render(ui), user: userEvent.setup() })

const backdrop = () => document.querySelector<HTMLElement>('.modal-bg')!

describe('Modal', () => {
  it('pushes its name on modalStack while open and pops it when closed', () => {
    const { rerender } = renderWithProviders(<Modal name="m1" open onOpenChange={() => {}} />)
    expect(useUiStore.getState().modalStack).toEqual(['m1'])
    rerender(<Modal name="m1" open={false} onOpenChange={() => {}} />)
    expect(useUiStore.getState().modalStack).toEqual([])
  })

  it('closes on the modal-hotkey Escape', () => {
    renderWithProviders(<Harness />)
    expect(screen.getByText('modal body')).toBeInTheDocument()
    act(() => bus.emit('modal-hotkey', 'Escape'))
    expect(screen.queryByText('modal body')).not.toBeInTheDocument()
  })

  it('closes on Escape even when persistent (legacy Modal.hotkey ignores persistent)', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness persistent onChange={onChange} />)
    act(() => bus.emit('modal-hotkey', 'Escape'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('ignores the hotkey while another modal is on top of the stack (legacy innerModalOpen)', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    act(() => useUiStore.getState().pushModal('inner'))
    act(() => bus.emit('modal-hotkey', 'Escape'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ignores Escape from Radix and other hotkeys', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    act(() => bus.emit('modal-hotkey', 'ArrowRight'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('closes on a backdrop click', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    fireEvent.click(backdrop())
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('does not close on a backdrop click when persistent or processing', () => {
    const onChange = vi.fn()
    const { unmount } = renderWithProviders(<Harness persistent onChange={onChange} />)
    fireEvent.click(backdrop())
    unmount()
    renderWithProviders(<Harness processing onChange={onChange} />)
    fireEvent.click(backdrop())
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText('Please wait...')).toBeInTheDocument()
  })

  it('does not close when a press starts inside the content and ends on the backdrop', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    fireEvent.mouseDown(screen.getByText('modal body'))
    fireEvent.click(backdrop())
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(backdrop())
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('does not close on a backdrop click while a confirm prompt is showing', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    act(() => useUiStore.getState().showConfirm({ message: 'sure?', callback: () => {} }))
    fireEvent.click(backdrop())
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not close on a click inside the content', () => {
    const onChange = vi.fn()
    renderWithProviders(<Harness onChange={onChange} />)
    fireEvent.click(screen.getByText('modal body'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('moves focus into the modal content', () => {
    renderWithProviders(<Harness />)
    expect(screen.getByText('modal body').parentElement).toHaveFocus()
  })

  it('closes from the close button', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'Close modal' }))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('applies width, height, margin, z-index and background opacity like legacy', () => {
    renderWithProviders(<Harness width={800} height="100%" contentMarginTop={10} zIndex={70} bgOpacityClass="bg-primary/90" outerContent={<p>outer</p>} />)
    const content = screen.getByText('modal body').parentElement!
    expect(content.style.width).toBe('800px')
    expect(content.style.height).toBe('100%')
    expect(content.style.marginTop).toBe('10px')
    expect(backdrop()).toHaveClass('z-70', 'bg-primary/90')
    expect(screen.getByText('outer')).toBeInTheDocument()
  })

  it('defaults: width 500px, height unset, margin 50px, z-60, bg-primary/75', () => {
    renderWithProviders(<Harness />)
    const content = screen.getByText('modal body').parentElement!
    expect(content.style.width).toBe('500px')
    expect(content.style.marginTop).toBe('50px')
    expect(backdrop()).toHaveClass('z-60', 'bg-primary/75')
    expect(document.documentElement).toHaveClass('modal-open')
  })
})
