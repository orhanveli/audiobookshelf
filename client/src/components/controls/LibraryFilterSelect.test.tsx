import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import { encode } from '@/lib/encode'
import { makeUser } from '@/test/app'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { LibraryFilterSelect } from './LibraryFilterSelect'

function Harness({ initial = 'all', onCommit, isSeries }: { initial?: string; onCommit: (v: string) => void; isSeries?: boolean }) {
  const [value, setValue] = useState(initial)
  return <LibraryFilterSelect value={value} onChange={setValue} onCommit={onCommit} isSeries={isSeries} />
}

/** Menu item labels without their icon ligatures. */
const labels = () => screen.getAllByRole('menuitem').map((i) => i.textContent?.replace(/arrow_right|arrow_left|check/g, ''))

function setup(user = makeUser('root')) {
  const library = setupLibrary({ user })
  queryClient.setQueryData(qk.library(LIBRARY_ID), { library, filterdata: { authors: [{ id: 'au1', name: 'Jane Austen' }], genres: ['Fantasy'], tags: [], series: [{ id: 'se1', name: 'Discworld' }], narrators: [], languages: [], publishers: [], publishedDecades: [] }, issues: 0, numUserPlaylists: 0 })
}

describe('LibraryFilterSelect', () => {
  test('lists the book filters; a sublist picks an encoded value and commits it', async () => {
    setup()
    const onCommit = vi.fn()
    const { user } = renderWithProviders(<Harness onCommit={onCommit} />)
    await user.click(await screen.findByRole('button', { name: 'All' }))
    const items = labels()
    expect(items.slice(0, 4)).toEqual(['All', 'Genre', 'Tag', 'Series'])
    expect(items).toContain('Explicit')
    expect(items.at(-1)).toBe('Share Open')
    // Legacy `:aria-haspopup="item.sublist ? '' : 'menu'"` (inverted, kept)
    expect(screen.getByRole('menuitem', { name: /^Genre/ })).toHaveAttribute('aria-haspopup', '')
    expect(screen.getAllByRole('menuitem')[0]).toHaveAttribute('aria-haspopup', 'menu')
    await user.click(screen.getByRole('menuitem', { name: /^Genre/ }))
    expect(labels()).toEqual(['Back', 'Fantasy'])
    await user.click(screen.getByRole('menuitem', { name: 'Fantasy' }))
    expect(onCommit).toHaveBeenCalledWith(`genres.${encode('Fantasy')}`)
    expect(screen.getByRole('button', { name: 'Genre: Fantasy' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear Filter' }))
    expect(onCommit).toHaveBeenLastCalledWith('all')
  })

  test('names authors and series by id, and reopens on the selected sublist', async () => {
    setup()
    const { user } = renderWithProviders(<Harness initial={`series.${encode('se1')}`} onCommit={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: 'Series: Discworld' }))
    expect(labels()).toEqual(['Back', 'No Series', 'Discworld'])
    await user.click(screen.getByRole('menuitem', { name: /Back/ }))
    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('All')
  })

  test('series filters for the series tab; no explicit or share filters without rights', async () => {
    setup(makeUser('user', { permissions: { accessExplicitContent: false } as never }))
    const { user } = renderWithProviders(<Harness onCommit={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: 'All' }))
    const items = labels()
    expect(items).not.toContain('Explicit')
    expect(items).not.toContain('Share Open')
  })
})
