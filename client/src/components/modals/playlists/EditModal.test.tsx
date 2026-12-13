import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import type { Playlist } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { setupLibrary } from '@/test/bookshelf'
import { makePlaylist } from '@/test/collections-fixtures'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EditModal } from './EditModal'

const playlist = makePlaylist() as unknown as Playlist

describe('playlists EditModal', () => {
  test('save sends PATCH { name, description } and closes', async () => {
    setupLibrary()
    let body: unknown
    server.use(
      http.patch(apiPath('/api/playlists/pl1'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(playlist)
      })
    )
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist }))
    const description = await screen.findByDisplayValue('Playlist description')
    await user.clear(description)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ name: 'My Playlist', description: null }))
    await waitFor(() => expect(useUiStore.getState().modals.editPlaylist).toBeUndefined())
    expect(success).toHaveBeenCalledWith('Playlist updated')
  })

  test('unchanged fields send nothing', async () => {
    setupLibrary()
    const patch = vi.fn()
    server.use(http.patch(apiPath('/api/playlists/pl1'), () => (patch(), HttpResponse.json({}))))
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist }))
    await screen.findByDisplayValue('My Playlist')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(patch).not.toHaveBeenCalled()
  })

  test('remove confirms and sends DELETE', async () => {
    setupLibrary()
    const deleted = vi.fn()
    server.use(http.delete(apiPath('/api/playlists/pl1'), () => (deleted(), HttpResponse.json({}))))
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist }))
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to remove your playlist "My Playlist"?')
    act(() => useUiStore.getState().confirm?.callback(true))
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    await waitFor(() => expect(useUiStore.getState().modals.editPlaylist).toBeUndefined())
  })
})
