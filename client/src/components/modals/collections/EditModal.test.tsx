import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import type { Collection } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { makeUser } from '@/test/app'
import { setupLibrary } from '@/test/bookshelf'
import { makeCollection } from '@/test/collections-fixtures'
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

const collection = makeCollection({ description: null }) as unknown as Collection

describe('collections EditModal', () => {
  test('save sends PATCH { name, description } and closes', async () => {
    setupLibrary()
    let body: unknown
    server.use(
      http.patch(apiPath('/api/collections/col1'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(collection)
      })
    )
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection }))
    const name = await screen.findByDisplayValue('My Collection')
    await user.clear(name)
    await user.type(name, 'New Name')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ name: 'New Name', description: null }))
    await waitFor(() => expect(useUiStore.getState().modals.editCollection).toBeUndefined())
    expect(success).toHaveBeenCalledWith('Collection updated')
  })

  test('an empty name toasts and sends nothing', async () => {
    setupLibrary()
    const patch = vi.fn()
    server.use(http.patch(apiPath('/api/collections/col1'), () => (patch(), HttpResponse.json({}))))
    const error = vi.spyOn(toast, 'error')
    const { user } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection }))
    await user.clear(await screen.findByDisplayValue('My Collection'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(error).toHaveBeenCalledWith('Name is required')
    expect(patch).not.toHaveBeenCalled()
  })

  test('remove confirms, sends DELETE and closes; hidden without delete permission', async () => {
    setupLibrary()
    const deleted = vi.fn()
    server.use(http.delete(apiPath('/api/collections/col1'), () => (deleted(), HttpResponse.json({}))))
    const { user, unmount } = renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection }))
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    act(() => useUiStore.getState().confirm?.callback(true))
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    await waitFor(() => expect(useUiStore.getState().modals.editCollection).toBeUndefined())
    unmount()

    setupLibrary({ user: makeUser('user', { permissions: { download: true, update: true, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }) })
    renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection }))
    await screen.findByDisplayValue('My Collection')
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  })

  // Guards the render-phase init order; cannot fail with the real Modal (Radix Portal mounts after the init effect has run).
  test("a reopen never paints the previous open's values", async () => {
    setupLibrary()
    const first = makeCollection({ id: 'x1', name: 'First Name' }) as unknown as Collection
    const second = makeCollection({ id: 'x2', name: 'Second Name' }) as unknown as Collection
    renderWithProviders(<EditModal />)
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection: first }))
    await screen.findByDisplayValue('First Name')
    act(() => useUiStore.getState().closeGlobalModal('editCollection'))
    renderedValues.length = 0
    act(() => useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection: second }))
    await screen.findByDisplayValue('Second Name')
    expect(renderedValues).not.toContain('First Name')
  })
})
