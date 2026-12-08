import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Tooltip } from './Tooltip'

describe('Tooltip', () => {
  it('shows a string as plain text by default', async () => {
    const user = userEvent.setup()
    render(<Tooltip text="<b>bold</b>">Target</Tooltip>)
    await user.hover(screen.getByText('Target'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('<b>bold</b>')
    expect(document.querySelector('[data-slot="tooltip-content"] b, .tooltip-wrapper b')).toBeNull()
  })

  it('renders HTML only with the html opt-in', async () => {
    const user = userEvent.setup()
    render(
      <Tooltip text="<b>bold</b>" html>
        Target
      </Tooltip>
    )
    await user.hover(screen.getByText('Target'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('bold')
    expect(document.querySelector('.tooltip-wrapper b')).toHaveTextContent('bold')
  })

  it('disabled keeps it closed, and toggling disabled logs no warning', async () => {
    const error = vi.spyOn(console, 'error')
    const warn = vi.spyOn(console, 'warn')
    const user = userEvent.setup()
    const { rerender } = render(
      <Tooltip text="Tip" disabled>
        Target
      </Tooltip>
    )
    await user.hover(screen.getByText('Target'))
    expect(screen.queryByRole('tooltip')).toBeNull()
    rerender(<Tooltip text="Tip">Target</Tooltip>)
    await user.unhover(screen.getByText('Target'))
    await user.hover(screen.getByText('Target'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Tip')
    rerender(
      <Tooltip text="Tip" disabled>
        Target
      </Tooltip>
    )
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    error.mockRestore()
    warn.mockRestore()
  })
})
