import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import type { Collection } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { makeBook, makeCollection } from '@/test/collections-fixtures'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { AddCreateModal } from './AddCreateModal'

const book = makeBook('b1', 'Book One')
const withBook = { ...makeCollection({ id: 'c1', name: 'Has Book' }), libraryId: LIBRARY_ID } as unknown as Collection
const withoutBook = { ...makeCollection({ id: 'c2', name: 'Other', books: [makeBook('b2', 'Book Two')] }), libraryId: LIBRARY_ID } as unknown as Collection

function serveCollections(results: Collection[]) {
  const get = vi.fn()
  server.use(
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/collections`), () => {
      get()
      return HttpResponse.json({ results })
    })
  )
  return get
}

function capture(method: 'post' | 'delete', path: string) {
  const calls: { path: string; body: unknown }[] = []
  server.use(
    http[method](apiPath(path), async ({ request }) => {
      calls.push({ path: new URL(request.url).pathname, body: method === 'post' ? await request.json() : undefined })
      return HttpResponse.json({})
    })
  )
  return calls
}

const rowFor = (name: string) => screen.getByRole('link', { name }).closest('[data-testid="collection-item"]') as HTMLElement

describe('collections AddCreateModal', () => {
  test('lists the library collections from GET /api/libraries/:id/collections, the ones with the book first', async () => {
    setupLibrary()
    const get = serveCollections([withoutBook, withBook])
    const { queryClient } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Add to Collection' })).toBeInTheDocument()
    expect(screen.getByText('Book One', { selector: 'p.text-3xl' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByTestId('collection-item').map((r) => within(r).getByRole('link').textContent)).toEqual(['Has Book', 'Other']))
    expect(get).toHaveBeenCalledTimes(1)
    expect(queryClient.getQueryData(qk.libraryCollections(LIBRARY_ID))).toEqual([withoutBook, withBook])
  })

  test('the list follows the Query cache (socket updates)', async () => {
    setupLibrary()
    serveCollections([withoutBook])
    const { queryClient } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    await screen.findByRole('link', { name: 'Other' })
    act(() => queryClient.setQueryData<Collection[]>(qk.libraryCollections(LIBRARY_ID), (old) => [...(old ?? []), { ...withBook, name: 'Added Later' }]))
    expect(await screen.findByRole('link', { name: 'Added Later' })).toBeInTheDocument()
  })

  test('no collections shows the empty message', async () => {
    setupLibrary()
    serveCollections([])
    renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    expect(await screen.findByText('No Collections')).toBeInTheDocument()
  })

  test('a failed load toasts', async () => {
    setupLibrary()
    server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/collections`), () => new HttpResponse('x', { status: 500 })))
    const error = vi.spyOn(toast, 'error')
    renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('Failed to load data'))
  })

  test('single item: add posts { id }, remove sends DELETE /book/:id', async () => {
    setupLibrary()
    serveCollections([withBook, withoutBook])
    const added = capture('post', '/api/collections/c2/book')
    const removed = capture('delete', '/api/collections/c1/book/b1')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    await screen.findByRole('link', { name: 'Other' })
    await user.click(within(rowFor('Other')).getByRole('button', { name: 'add' }))
    await user.click(within(rowFor('Has Book')).getByRole('button', { name: 'remove' }))
    await waitFor(() => expect(added).toEqual([{ path: apiPath('/api/collections/c2/book'), body: { id: 'b1' } }]))
    await waitFor(() => expect(removed).toHaveLength(1))
  })

  test('batch: title and heading count the selection; add/remove post { books } to batch/add and batch/remove', async () => {
    setupLibrary()
    const both = { ...withBook, id: 'c3', name: 'Both', books: [makeBook('b1', 'Book One'), makeBook('b2', 'Book Two')] } as unknown as Collection
    const onlyB1 = { ...withBook, id: 'c1', name: 'Only One', books: [makeBook('b1', 'Book One')] } as unknown as Collection
    serveCollections([onlyB1, both])
    const added = capture('post', '/api/collections/c1/batch/add')
    const removed = capture('post', '/api/collections/c3/batch/remove')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => {
      useUiStore.setState({
        selectedMediaItems: [
          { id: 'b1', mediaType: 'book' },
          { id: 'b2', mediaType: 'book' }
        ]
      })
      useUiStore.getState().openGlobalModal({ kind: 'batchCollections' })
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Add 2 Books to Collection' })).toBeInTheDocument()
    expect(screen.getByText('2 items selected')).toBeInTheDocument()
    // Only a collection holding every selected book counts as included
    await waitFor(() => expect(screen.getAllByTestId('collection-item').map((r) => within(r).getByRole('link').textContent)).toEqual(['Both', 'Only One']))
    await user.click(within(rowFor('Only One')).getByRole('button', { name: 'add' }))
    await user.click(within(rowFor('Both')).getByRole('button', { name: 'remove' }))
    await waitFor(() => expect(added).toEqual([{ path: apiPath('/api/collections/c1/batch/add'), body: { books: ['b1', 'b2'] } }]))
    await waitFor(() => expect(removed).toEqual([{ path: apiPath('/api/collections/c3/batch/remove'), body: { books: ['b1', 'b2'] } }]))
  })

  test('create posts the AddCreateModal body and clears the name', async () => {
    setupLibrary()
    serveCollections([])
    const created = capture('post', '/api/collections')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    const input = await screen.findByPlaceholderText('New collection name')
    await user.type(input, 'Fresh')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(created).toEqual([{ path: apiPath('/api/collections'), body: { books: ['b1'], libraryId: LIBRARY_ID, name: 'Fresh' } }]))
    await waitFor(() => expect(input).toHaveValue(''))
  })

  test('create with an empty name sends nothing', async () => {
    setupLibrary()
    serveCollections([])
    const created = capture('post', '/api/collections')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    await screen.findByPlaceholderText('New collection name')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(created).toEqual([])
  })

  test('the collection link closes the modal', async () => {
    setupLibrary()
    serveCollections([withBook])
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'collections', libraryItem: book }))
    await user.click(await screen.findByRole('link', { name: 'Has Book' }))
    await waitFor(() => expect(useUiStore.getState().modals.collections).toBeUndefined())
  })
})
