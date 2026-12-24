import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

const backdrop = () => document.querySelector<HTMLElement>('.modal-bg')!

describe('prompt/Dialog', () => {
  it('ignores backdrop clicks and Escape by default (legacy never closed it itself)', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(
      <Dialog open onOpenChange={onOpenChange} title="Prompt" width={320}>
        <p>body</p>
      </Dialog>
    )
    expect(screen.getByRole('dialog', { name: 'Prompt' })).toBeInTheDocument()
    expect(screen.getByText('body').parentElement!.style.width).toBe('320px')
    await user.click(backdrop())
    await user.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('persistent={false}: a backdrop click closes it, a click in the content does not', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(
      <Dialog open onOpenChange={onOpenChange} persistent={false} ariaLabel="Prompt">
        <p>body</p>
      </Dialog>
    )
    expect(screen.getByRole('dialog', { name: 'Prompt' })).toBeInTheDocument()
    await user.click(screen.getByText('body'))
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(backdrop())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
