import { screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { LibraryWithFilterData } from '@/api/types/library'
import { useLibraryStore } from '@/stores/library'
import { renderWithProviders } from '@/test/render'
import { MultiSelectQueryInput, type QueryItem } from './MultiSelectQueryInput'

function Harness() {
  const [value, setValue] = useState<QueryItem[]>([])
  return <MultiSelectQueryInput label="Authors" filterKey="authors" value={value} onChange={setValue} />
}

const chips = () =>
  within(screen.getByRole('list'))
    .queryAllByRole('listitem')
    .map((li) => li.textContent?.replace(/edit|close/g, '').trim())

describe('MultiSelectQueryInput', () => {
  it('searches the current library authors and adds a match or a new item', async () => {
    useLibraryStore.setState({ currentLibraryId: 'lib1' })
    queryClient.setQueryData(qk.library('lib1'), {
      filterdata: {
        authors: [
          { id: 'au1', name: 'John Doe' },
          { id: 'au2', name: 'Jane Roe' }
        ]
      }
    } as LibraryWithFilterData)
    const { user } = renderWithProviders(<Harness />)
    const input = await screen.findByLabelText('Authors')
    await user.click(input)
    await user.keyboard('doe')
    await user.click(await screen.findByRole('option', { name: 'John Doe' }))
    expect(chips()).toEqual(['John Doe'])

    await user.keyboard('Zed{Enter}')
    await waitFor(() => expect(chips()).toEqual(['John Doe', 'Zed']))
  })
})
