import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import type { Playlist } from '@/api/types/misc'
import { api } from '@/lib/http'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { setupLibrary } from '@/test/bookshelf'
import { makePlaylist } from '@/test/collections-fixtures'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EditModal } from './EditModal'

// Records every value the name input is rendered with (a rendered value is a painted one).
const renderedValues = vi.hoisted(() => [] as unknown[])
vi.mock('@/components/ui/TextInputWithLabel', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/components/ui/TextInputWithLabel')>()
  return {
    ...mod,
    TextInputWithLabel: (props: Parameters<typeof mod.TextInputWithLabel>[0]) => {
      renderedValues.push(props.value)
      return mod.TextInputWithLabel(props)
    }
  }
})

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
    const patch = vi.spyOn(api, 'patch')
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist }))
    await screen.findByDisplayValue('My Playlist')
    await user.click(screen.getByRole('button', { name: 'Save' }))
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

  // Guards the render-phase init order; cannot fail with the real Modal (Radix Portal mounts after the init effect has run).
  test("a reopen never paints the previous open's values", async () => {
    setupLibrary()
    const first = makePlaylist({ id: 'x1', name: 'First Name' }) as unknown as Playlist
    const second = makePlaylist({ id: 'x2', name: 'Second Name' }) as unknown as Playlist
    renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist: first }))
    await screen.findByDisplayValue('First Name')
    act(() => useUiStore.getState().closeGlobalModal('editPlaylist'))
    renderedValues.length = 0
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editPlaylist', playlist: second }))
    await screen.findByDisplayValue('Second Name')
    expect(renderedValues).not.toContain('First Name')
  })
})
