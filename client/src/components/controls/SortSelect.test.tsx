import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { FilterSelect } from './FilterSelect'
import { SortSelect } from './SortSelect'

const items = [
  { text: 'Name', value: 'name' },
  { text: 'Added', value: 'addedAt' }
]

function SortHarness({ onCommit }: { onCommit: (v: string) => void }) {
  const [value, setValue] = useState('name')
  const [desc, setDesc] = useState(false)
  return (
    <>
      <SortSelect value={value} onChange={setValue} descending={desc} onDescendingChange={setDesc} items={items} onCommit={onCommit} />
      <p data-testid="state">{`${value} ${desc}`}</p>
    </>
  )
}

function FilterHarness({ onCommit }: { onCommit: (v: string) => void }) {
  const [value, setValue] = useState('all')
  return <FilterSelect value={value} onChange={setValue} items={[{ text: 'All', value: 'all' }, ...items]} onCommit={onCommit} />
}

describe('SortSelect', () => {
  test('picks a value, and picking the selected one flips the direction', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<SortHarness onCommit={onCommit} />)
    await user.click(screen.getByRole('button', { name: /Name/ }))
    await user.click(screen.getByRole('menuitem', { name: /Name/ }))
    expect(screen.getByTestId('state')).toHaveTextContent('name true')
    await user.click(screen.getByRole('button', { name: /Name/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Added' }))
    expect(screen.getByTestId('state')).toHaveTextContent('addedAt true')
    expect(onCommit).toHaveBeenLastCalledWith('addedAt')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('FilterSelect', () => {
  test('picks a value, ignores the selected one and clears back to all', async () => {
    const user = userEvent.setup()
    const onCommit = vi.fn()
    render(<FilterHarness onCommit={onCommit} />)
    await user.click(screen.getByRole('button', { name: 'All' }))
    await user.click(screen.getByRole('menuitem', { name: 'Added' }))
    expect(onCommit).toHaveBeenCalledWith('addedAt')
    await user.click(screen.getByRole('button', { name: 'Added' }))
    await user.click(screen.getByRole('menuitem', { name: /^Added/ }))
    expect(onCommit).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Clear Filter' }))
    expect(onCommit).toHaveBeenLastCalledWith('all')
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument()
  })
})
