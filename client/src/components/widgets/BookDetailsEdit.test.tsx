import { act, screen, waitFor } from '@testing-library/react'
import { createRef, useState } from 'react'
import type { BookLibraryItem } from '@/api/types/library-item'
import { describe, expect, it, vi } from 'vitest'
import { http, HttpResponse } from 'msw/http'
import { makeLibrary, signIn, useAppHandlers } from '@/test/app'
import { makeBook, makePodcast } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { BookDetailsEdit, type BookDetailsEditHandle } from './BookDetailsEdit'
import { PodcastDetailsEdit, type PodcastDetailsEditHandle } from './PodcastDetailsEdit'

function renderBook(item = makeBook(), filterGenres: string[] = []) {
  signIn()
  useAppHandlers()
  if (filterGenres.length) server.use(http.get(apiPath('/api/libraries/:id'), () => HttpResponse.json({ library: makeLibrary('lib1'), filterdata: { authors: [], genres: filterGenres, tags: [], series: [], narrators: [], languages: [], publishers: [], publishedDecades: [] }, issues: 0, numUserPlaylists: 0 })))
  const ref = createRef<BookDetailsEditHandle>()
  const onChange = vi.fn()
  const onSubmit = vi.fn()
  const r = renderWithProviders(<BookDetailsEdit ref={ref} libraryItem={item} onChange={onChange} onSubmit={onSubmit} />)
  return { ...r, ref, onChange, onSubmit }
}

describe('BookDetailsEdit handle (legacy $refs methods)', () => {
  it('getDetails: no changes, then only the changed keys; tags apart from metadata', async () => {
    const { ref, user, onChange } = renderBook()
    await screen.findByLabelText('Title')
    expect(ref.current?.getDetails()).toEqual({ updatePayload: {}, hasChanges: false })
    await user.type(screen.getByLabelText('Publisher'), 'Pub')
    expect(onChange).toHaveBeenLastCalledWith({ libraryItemId: 'li1', hasChanges: true })
    await user.type(screen.getByLabelText('Tags'), 'New{Enter}')
    expect(ref.current?.getDetails()).toEqual({ updatePayload: { metadata: { publisher: 'Pub' }, tags: ['Tag1', 'New'] }, hasChanges: true })
  })

  it('getDetails trims only the focused input, as legacy blur: untouched stored whitespace is no change', async () => {
    const { ref, user } = renderBook(makeBook('li1', { title: 'Foo ', publisher: 'Pub ' }))
    await screen.findByLabelText('Title')
    expect(ref.current?.getDetails()).toEqual({ updatePayload: {}, hasChanges: false })
    await user.type(screen.getByLabelText('Subtitle'), '  Sub  ')
    expect(screen.getByLabelText('Subtitle')).toHaveFocus()
    expect(ref.current?.getDetails().updatePayload).toEqual({ metadata: { subtitle: 'Sub' } })
  })

  it('getDetails counts text typed in a chip input but not entered (read while it still has focus)', async () => {
    const { ref, user } = renderBook()
    await user.type(await screen.findByLabelText('Genres'), 'Horror')
    expect(screen.getByLabelText('Genres')).toHaveFocus()
    expect(ref.current?.getDetails().updatePayload).toEqual({ metadata: { genres: ['Fantasy', 'Horror'] } })
  })

  it('a chip commit not rendered yet is not applied twice (a known item is not toggled back out)', async () => {
    const { ref, user, onChange } = renderBook(makeBook(), ['Horror'])
    const seen: unknown[] = []
    // Called from the chip's blur timer: its list is committed, the cleared input is not rendered yet.
    onChange.mockImplementation(() => seen.push(ref.current?.getDetails().updatePayload))
    await user.type(await screen.findByLabelText('Genres'), 'Horror')
    await screen.findByRole('option', { name: 'Horror' })
    await user.tab()
    await waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]).toEqual({ metadata: { genres: ['Fantasy', 'Horror'] } })
  })

  it('getTitleAndAuthorName joins the author names', async () => {
    const { ref } = renderBook(
      makeBook('li1', {
        authors: [
          { id: 'a1', name: 'A' },
          { id: 'a2', name: 'B' }
        ]
      })
    )
    await screen.findByLabelText('Title')
    expect(ref.current?.getTitleAndAuthorName()).toEqual({ title: 'Book li1', author: 'A, B' })
  })

  it('mapBatchDetails overwrite replaces; append merges lists without duplicates (authors by name or id)', async () => {
    const { ref, onChange } = renderBook()
    await screen.findByLabelText('Title')
    act(() => ref.current?.mapBatchDetails({ publisher: 'P', genres: ['X'], tags: ['T2'] }))
    expect(onChange).toHaveBeenLastCalledWith({ libraryItemId: 'li1', hasChanges: true })
    expect(ref.current?.getDetails().updatePayload).toEqual({ metadata: { publisher: 'P', genres: ['X'] }, tags: ['T2'] })
    act(() =>
      ref.current?.mapBatchDetails(
        {
          genres: ['X', 'Y'],
          narrators: ['Narrator N'],
          tags: ['T2', 'T3'],
          authors: [
            { id: 'zz', name: ' author a ' },
            { id: 'a9', name: 'New' }
          ]
        },
        'append'
      )
    )
    expect(ref.current?.getDetails().updatePayload).toEqual({
      metadata: {
        publisher: 'P',
        genres: ['X', 'Y'],
        authors: [
          { id: 'a1', name: 'Author A' },
          { id: 'a9', name: 'New' }
        ]
      },
      tags: ['T2', 'T3']
    })
  })

  it('a new libraryItem object re-inits the form, dropping unsaved edits', async () => {
    signIn()
    useAppHandlers()
    let setItem: (item: BookLibraryItem) => void = () => {}
    function Harness() {
      const [item, set] = useState(makeBook())
      setItem = set
      return <BookDetailsEdit libraryItem={item} />
    }
    const { user } = renderWithProviders(<Harness />)
    const title = await screen.findByLabelText('Title')
    await user.type(title, ' edited')
    expect(title).toHaveValue('Book li1 edited')
    act(() => setItem(makeBook('li1', { title: 'Reloaded' })))
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Reloaded'))
  })
})

describe('PodcastDetailsEdit handle', () => {
  it('getDetails: untouched stored whitespace is no change (legacy trims only on blur)', async () => {
    signIn()
    useAppHandlers()
    const ref = createRef<PodcastDetailsEditHandle>()
    const pod = makePodcast()
    pod.media.metadata.title = 'Pod Show '
    renderWithProviders(<PodcastDetailsEdit ref={ref} libraryItem={pod} />)
    await screen.findByLabelText('Title')
    expect(ref.current?.getDetails()).toEqual({ updatePayload: {}, hasChanges: false })
  })

  it('getDetails, getTitleAndAuthorName and mapBatchDetails', async () => {
    signIn()
    useAppHandlers()
    const ref = createRef<PodcastDetailsEditHandle>()
    renderWithProviders(<PodcastDetailsEdit ref={ref} libraryItem={makePodcast()} />)
    await screen.findByLabelText('Title')
    expect(ref.current?.getDetails().hasChanges).toBe(false)
    expect(ref.current?.getTitleAndAuthorName()).toEqual({ title: 'Pod Show', author: 'Host' })
    act(() => ref.current?.mapBatchDetails({ genres: ['News'], language: 'en' }))
    act(() => ref.current?.mapBatchDetails({ genres: ['Talk'], tags: ['x'] }, 'append'))
    expect(ref.current?.getDetails().updatePayload).toEqual({ metadata: { genres: ['News', 'Talk'], language: 'en' }, tags: ['x'] })
  })
})
