import { act, screen, waitFor } from '@testing-library/react'
import { createRef, useState, type Ref } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { LibraryWithFilterData } from '@/api/types/library'
import { useLibraryStore } from '@/stores/library'
import { renderWithProviders } from '@/test/render'
import type { ChipInputHandle } from './MultiSelect'
import { MultiSelectQueryInput, type QueryItem } from './MultiSelectQueryInput'

function Harness({ handle, onChange }: { handle?: Ref<ChipInputHandle>; onChange?: (v: QueryItem[]) => void }) {
  const [value, setValue] = useState<QueryItem[]>([])
  return (
    <MultiSelectQueryInput
      ref={handle}
      label="Authors"
      filterKey="authors"
      value={value}
      onChange={(v) => {
        onChange?.(v)
        setValue(v)
      }}
    />
  )
}

const chips = () => Array.from(document.querySelectorAll('[data-chip]')).map((li) => li.textContent?.replace(/edit|close/g, '').trim())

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

  it('forceBlur commits the pending text synchronously as a new item, once, and blurs the input (legacy forceBlur)', async () => {
    useLibraryStore.setState({ currentLibraryId: 'lib1' })
    queryClient.setQueryData(qk.library('lib1'), { filterdata: { authors: [] } } as unknown as LibraryWithFilterData)
    const onChange = vi.fn()
    const handle = createRef<ChipInputHandle>()
    const { user } = renderWithProviders(<Harness handle={handle} onChange={onChange} />)
    const input = await screen.findByLabelText('Authors')
    await user.type(input, '  Zed ')
    act(() => handle.current?.forceBlur())
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith([{ id: expect.stringMatching(/^new-/), name: 'Zed' }])
    expect(input).not.toHaveFocus()
    await new Promise((r) => setTimeout(r, 80))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(chips()).toEqual(['Zed'])
  })

  it('forceBlur trims whitespace-only pending text to empty and commits nothing (legacy forceBlur trims textInput first)', async () => {
    useLibraryStore.setState({ currentLibraryId: 'lib1' })
    queryClient.setQueryData(qk.library('lib1'), { filterdata: { authors: [] } } as unknown as LibraryWithFilterData)
    const onChange = vi.fn()
    const handle = createRef<ChipInputHandle>()
    const { user } = renderWithProviders(<Harness handle={handle} onChange={onChange} />)
    const input = await screen.findByLabelText('Authors')
    await user.type(input, '   ')
    act(() => handle.current?.forceBlur())
    expect(input).toHaveValue('')
    expect(onChange).not.toHaveBeenCalled()
  })
})
