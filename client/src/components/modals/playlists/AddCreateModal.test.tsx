import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import type { LibraryWithFilterData } from '@/api/types/library'
import type { Playlist } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { makeBook, makeEpisode, makePlaylist, makePodcast } from '@/test/collections-fixtures'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { AddCreateModal } from './AddCreateModal'

const book = makeBook('b1', 'Book One')
const episode = makeEpisode('e1', 'Episode One')
const podcast = makePodcast([episode])
const zeta = { ...makePlaylist({ id: 'p1', name: 'Zeta' }), libraryId: LIBRARY_ID } as unknown as Playlist
const alpha = { ...makePlaylist({ id: 'p2', name: 'Alpha', items: [] }), libraryId: LIBRARY_ID } as unknown as Playlist
const beta = { ...makePlaylist({ id: 'p3', name: 'Beta', items: [] }), libraryId: LIBRARY_ID } as unknown as Playlist

function servePlaylists(results: Playlist[]) {
  server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/playlists`), () => HttpResponse.json({ results })))
}

function capture(path: string) {
  const calls: unknown[] = []
  server.use(
    http.post(apiPath(path), async ({ request }) => {
      calls.push(await request.json())
      return HttpResponse.json({})
    })
  )
  return calls
}

const rowFor = (name: string) => screen.getByRole('link', { name }).closest('[data-testid="playlist-item"]') as HTMLElement
const names = () => screen.getAllByTestId('playlist-item').map((r) => within(r).getByRole('link').textContent)

describe('playlists AddCreateModal', () => {
  test('lists the playlists: those with the item first, then by name; sets numUserPlaylists like legacy setUserPlaylists', async () => {
    setupLibrary()
    servePlaylists([beta, zeta, alpha])
    const { queryClient } = renderWithProviders(<AddCreateModal />)
    queryClient.setQueryData<Partial<LibraryWithFilterData>>(qk.library(LIBRARY_ID), { numUserPlaylists: 7 })
    act(() => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: book }] }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Add to Playlist' })).toBeInTheDocument()
    await waitFor(() => expect(names()).toEqual(['Zeta', 'Alpha', 'Beta']))
    expect(screen.getByText('Book One', { selector: 'p.text-3xl' })).toBeInTheDocument()
    expect(queryClient.getQueryData<LibraryWithFilterData>(qk.library(LIBRARY_ID))?.numUserPlaylists).toBe(3)
  })

  test('the title is the episode title for an episode', async () => {
    setupLibrary()
    servePlaylists([])
    renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: podcast, episode }] }))
    expect(await screen.findByText('Episode One', { selector: 'p.text-3xl' })).toBeInTheDocument()
    expect(screen.getByText('You have no playlists')).toBeInTheDocument()
  })

  test('add and remove post { items } to batch/add and batch/remove', async () => {
    setupLibrary()
    servePlaylists([zeta, alpha])
    const added = capture('/api/playlists/p2/batch/add')
    const removed = capture('/api/playlists/p1/batch/remove')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: podcast, episode }] }))
    await screen.findByRole('link', { name: 'Alpha' })
    await user.click(within(rowFor('Alpha')).getByRole('button', { name: 'add' }))
    await user.click(within(rowFor('Zeta')).getByRole('button', { name: 'remove' }))
    await waitFor(() => expect(added).toEqual([{ items: [{ libraryItemId: 'pod1', episodeId: 'e1' }] }]))
    await waitFor(() => expect(removed).toEqual([{ items: [{ libraryItemId: 'pod1', episodeId: 'e1' }] }]))
  })

  test('batch: heading and title count the items', async () => {
    setupLibrary()
    servePlaylists([])
    renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: book }, { libraryItem: makeBook('b2', 'Two') }] }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Add 2 Items to Playlist' })).toBeInTheDocument()
    expect(screen.getByText('2 items selected')).toBeInTheDocument()
  })

  test('create posts the AddCreateModal body; a failure toasts with the server message', async () => {
    setupLibrary()
    servePlaylists([])
    const created = capture('/api/playlists')
    const { user } = renderWithProviders(<AddCreateModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: book }] }))
    const input = await screen.findByPlaceholderText('New playlist name')
    await user.type(input, 'Fresh')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(created).toEqual([{ items: [{ libraryItemId: 'b1', episodeId: null }], libraryId: LIBRARY_ID, name: 'Fresh' }]))
    await waitFor(() => expect(input).toHaveValue(''))

    server.use(http.post(apiPath('/api/playlists'), () => new HttpResponse('Bad name', { status: 400 })))
    const error = vi.spyOn(toast, 'error')
    await user.type(input, 'Again')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('Failed to create playlist: Bad name'))
  })
})
