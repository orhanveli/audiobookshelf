import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

const items = [
  { text: 'One', value: 'one' },
  { text: 'Two', value: 'two' }
]

describe('modals/Dialog', () => {
  it('lists the items, marks the selected one and reports a pick', async () => {
    const onAction = vi.fn()
    const user = userEvent.setup()
    render(<Dialog open onOpenChange={() => {}} title="Pick one" items={items} selected="two" onAction={onAction} />)
    expect(screen.getByRole('dialog', { name: 'Pick one' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Two' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('option', { name: 'Two' })).toHaveClass('bg-success/10')
    expect(screen.getByRole('option', { name: 'One' })).toHaveAttribute('aria-selected', 'false')
    await user.click(screen.getByRole('option', { name: 'One' }))
    expect(onAction).toHaveBeenCalledWith('one')
  })

  it('a click around the list closes it; a click in the list does not', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    render(<Dialog open onOpenChange={onOpenChange} ariaLabel="Actions" items={items} onAction={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Actions' })).toBeInTheDocument()
    await user.click(screen.getByRole('listbox'))
    expect(onOpenChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('listbox').parentElement!.parentElement!)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
