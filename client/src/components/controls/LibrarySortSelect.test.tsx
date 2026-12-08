import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { updateUserSettings } from '@/stores/user-settings'
import { setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { LibrarySortSelect } from './LibrarySortSelect'

function Harness({ initial, onCommit }: { initial: string; onCommit: (v: string) => void }) {
  const [value, setValue] = useState(initial)
  const [desc, setDesc] = useState(true)
  return (
    <>
      <LibrarySortSelect value={value} onChange={setValue} descending={desc} onDescendingChange={setDesc} onCommit={onCommit} />
      <p data-testid="state">{`${value} ${desc}`}</p>
    </>
  )
}

describe('LibrarySortSelect', () => {
  test('a title sort defaults to ascending; picking it again flips the direction', async () => {
    setupLibrary()
    const onCommit = vi.fn()
    const { user } = renderWithProviders(<Harness initial="addedAt" onCommit={onCommit} />)
    await user.click(await screen.findByRole('button', { name: /Added At/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Title' }))
    expect(screen.getByTestId('state')).toHaveTextContent('media.metadata.title false')
    expect(onCommit).toHaveBeenCalledWith('media.metadata.title')
    await user.click(screen.getByRole('button', { name: /Title/ }))
    await user.click(screen.getByRole('menuitem', { name: /Title/ }))
    expect(screen.getByTestId('state')).toHaveTextContent('media.metadata.title true')
  })

  test('an unknown sort falls back to the first item; series filters add Sequence', async () => {
    setupLibrary()
    updateUserSettings({ filterBy: 'series.abc' })
    const { user } = renderWithProviders(<Harness initial="nope" onCommit={vi.fn()} />)
    expect(await screen.findByTestId('state')).toHaveTextContent('media.metadata.title false')
    await user.click(screen.getByRole('button', { name: /Title/ }))
    expect(screen.getAllByRole('menuitem').at(-1)).toHaveTextContent('Sequence')
  })
})
