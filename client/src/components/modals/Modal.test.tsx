import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useHotkeys } from '@/lib/hotkeys'
import { useUiStore } from '@/stores/ui'
import { Dropdown } from '../ui/Dropdown'
import { Modal, type ModalProps } from './Modal'

type Props = Partial<Omit<ModalProps, 'title' | 'ariaLabel'>> & { title?: string }

function Harness({ onChange, ...props }: Props & { onChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(true)
  return (
    <Modal
      name="test-modal"
      ariaLabel="Test modal"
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
  it('is announced by its title, or by ariaLabel without one; a nameless Modal fails the typecheck', () => {
    const { rerender } = renderWithProviders(<Modal name="edit-item" title="Edit book" open onOpenChange={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Edit book' })).toBeInTheDocument()
    rerender(<Modal name="edit-item" ariaLabel="Item details" open onOpenChange={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Item details' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'edit-item' })).not.toBeInTheDocument()
    // @ts-expect-error a Modal needs a title or an ariaLabel
    const nameless = <Modal name="x" open={false} onOpenChange={() => {}} />
    expect(nameless).toBeTruthy()
  })

  it('pushes its name on modalStack while open and pops it when closed', () => {
    const { rerender } = renderWithProviders(<Modal name="m1" ariaLabel="m1" open onOpenChange={() => {}} />)
    expect(useUiStore.getState().modalStack).toEqual(['m1'])
    rerender(<Modal name="m1" ariaLabel="m1" open={false} onOpenChange={() => {}} />)
    expect(useUiStore.getState().modalStack).toEqual([])
  })

  it('closes on Escape', async () => {
    const { user } = renderWithProviders(<Harness />)
    expect(screen.getByText('modal body')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('modal body')).not.toBeInTheDocument()
  })

  it('closes on Escape even when persistent (legacy Modal.hotkey ignores persistent)', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness persistent onChange={onChange} />)
    await user.keyboard('{Escape}')
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('ignores Escape while another modal is on top of the stack (legacy innerModalOpen)', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(<Harness onChange={onChange} />)
    act(() => useUiStore.getState().pushModal('inner'))
    await user.keyboard('{Escape}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ignores Escape while typing in a field (legacy checkActiveElementIsInput) and the modal-hotkey bus', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(
      <Modal name="m" ariaLabel="m" open onOpenChange={onChange}>
        <input aria-label="Field" />
      </Modal>
    )
    await user.click(screen.getByLabelText('Field'))
    await user.keyboard('{Escape}')
    act(() => bus.emit('modal-hotkey', 'Escape'))
    act(() => bus.emit('modal-hotkey', 'ArrowRight'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Escape closes the modal and keeps a batch selection (legacy: the open modal takes Escape first)', () => {
    useUiStore.setState({ selectedMediaItems: [{ id: 'li1' } as never] })
    function WithHotkeys() {
      useHotkeys()
      const [open, setOpen] = useState(true)
      // A browser runs microtasks between listeners, so React commits the close before a later listener runs; jsdom's
      // synthetic dispatch does not, and flushSync stands in for that.
      return <Modal name="test-modal" ariaLabel="Test modal" open={open} onOpenChange={(v) => flushSync(() => setOpen(v))} />
    }
    renderWithProviders(<WithHotkeys />)
    // useHotkeys reads keyCode, which user-event leaves at 0.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape', keyCode: 27 })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(useUiStore.getState().selectedMediaItems).toHaveLength(1)
  })

  it('Escape with a menu open closes only the menu; a second Escape closes the modal', async () => {
    const onChange = vi.fn()
    const { user } = renderWithProviders(
      <Modal name="m" ariaLabel="m" open onOpenChange={onChange}>
        <Dropdown label="Pick" value="one" items={['one', 'two']} onChange={() => {}} />
      </Modal>
    )
    await user.click(screen.getByRole('button', { name: 'Pick: one' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('an inner modal takes the Escape; the outer one stays open', async () => {
    const outer = vi.fn()
    const inner = vi.fn()
    const { user } = renderWithProviders(
      <Modal name="outer" ariaLabel="outer" open onOpenChange={outer}>
        <Modal name="inner" ariaLabel="inner" open onOpenChange={inner} />
      </Modal>
    )
    await user.keyboard('{Escape}')
    expect(inner).toHaveBeenCalledWith(false)
    expect(outer).not.toHaveBeenCalled()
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
