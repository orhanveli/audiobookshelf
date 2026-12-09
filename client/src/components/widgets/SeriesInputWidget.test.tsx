import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { SeriesItem } from '@/api/types/item-edit'
import { toast } from '@/lib/toast'
import { makeLibrary, signIn, useAppHandlers } from '@/test/app'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { SeriesInputWidget } from './SeriesInputWidget'

function Harness({ initial, onChange }: { initial: SeriesItem[]; onChange: (v: SeriesItem[]) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <SeriesInputWidget
      value={value}
      onChange={(v) => {
        onChange(v)
        setValue(v)
      }}
    />
  )
}

function setup(initial: SeriesItem[] = []) {
  signIn()
  useAppHandlers([makeLibrary('lib1')])
  server.use(http.get(apiPath('/api/libraries/:id'), () => HttpResponse.json({ library: makeLibrary('lib1'), filterdata: { authors: [], genres: [], tags: [], series: [{ id: 'se1', name: 'Known Saga' }], narrators: [], languages: [], publishers: [], publishedDecades: [] }, issues: 0, numUserPlaylists: 0 })))
  const onChange = vi.fn()
  const r = renderWithProviders(<Harness initial={initial} onChange={onChange} />)
  return { ...r, onChange }
}

describe('SeriesInputWidget', () => {
  it('adds a series through the inner modal, reusing the id of a known series with that name', async () => {
    const { user, onChange } = setup()
    await user.click(await screen.findByRole('button', { name: 'Add' }))
    const dialog = await screen.findByRole('dialog', { name: 'Series' })
    await user.type(screen.getByLabelText('Series Name'), 'known saga')
    await screen.findByRole('option', { name: 'Known Saga' }) // filter data loaded: the id reuse depends on it
    await user.type(screen.getByLabelText('Sequence'), '3')
    // The name commits 50 ms after its blur (frozen InputDropdown timer, no DOM change to wait for): let it land after the sequence.
    await new Promise((r) => setTimeout(r, 80))
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([{ id: 'se1', name: 'known saga', sequence: '3', displayName: 'known saga #3' }]))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(screen.getByText('known saga #3')).toBeInTheDocument()
  })

  it('refuses an empty name and a duplicate name', async () => {
    const error = vi.spyOn(toast, 'error')
    const { user } = setup([{ id: 'se2', name: 'Mine', sequence: '' }])
    await user.click(await screen.findByRole('button', { name: 'Add' }))
    await user.click(await screen.findByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Must enter a series')
    await user.type(screen.getByLabelText('Series Name'), 'mine')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenLastCalledWith('Cannot add two series with the same name')
  })

  it('edits the sequence of a chip; a changed sequence with a space is refused', async () => {
    const { user, onChange } = setup([{ id: 'se1', name: 'Known Saga', sequence: '1' }])
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const sequence = await screen.findByLabelText('Sequence')
    await user.clear(sequence)
    await user.type(sequence, '2 b')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(screen.getByText('Series sequence cannot contain spaces')).toBeInTheDocument()
    await user.clear(sequence)
    await user.type(sequence, '2')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onChange).toHaveBeenLastCalledWith([{ id: 'se1', name: 'Known Saga', sequence: '2', displayName: 'Known Saga #2' }])
  })
})
