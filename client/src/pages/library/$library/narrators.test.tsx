import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useUiStore } from '@/stores/ui'
import { makeUser } from '@/test/app'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './narrators'

const narrators = [
  { id: 'Sm9obiBEb2U=', name: 'John Doe', numBooks: 5 },
  { id: 'QW5uIExlZQ==', name: 'Ann Lee', numBooks: 1 }
]
let loads = 0
beforeEach(() => {
  loads = 0
  server.use(
    http.get(apiPath(`/api/libraries/${LIBRARY_ID}/narrators`), () => {
      loads++
      return HttpResponse.json({ narrators })
    })
  )
})

describe('narrators page', () => {
  test('lists narrators linking to the bookshelf filter', async () => {
    setupLibrary()
    renderWithProviders(<Page />)
    const link = await screen.findByRole('link', { name: 'John Doe' })
    expect(link).toHaveAttribute('href', '/library/library-123/bookshelf?filter=narrators.Sm9obiBEb2U%3D')
    expect(screen.getAllByRole('button', { name: 'edit' })).toHaveLength(2)
  })

  test('rename is PATCH …/narrators/:id, then reloads', async () => {
    setupLibrary()
    const patched = vi.fn()
    server.use(
      http.patch(apiPath(`/api/libraries/${LIBRARY_ID}/narrators/:id`), async ({ request, params }) => {
        patched(params.id, await request.json())
        return HttpResponse.json({ updated: 3 })
      })
    )
    const { user } = renderWithProviders(<Page />)
    await screen.findByRole('link', { name: 'John Doe' })
    await user.click(screen.getAllByRole('button', { name: 'edit' })[0])
    const input = screen.getByDisplayValue('John Doe')
    await user.clear(input)
    await user.type(input, '  Jon Doe ')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patched).toHaveBeenCalledWith('Sm9obiBEb2U=', { name: 'Jon Doe' }))
    await waitFor(() => expect(loads).toBe(2))
  })

  test('delete is DELETE …/narrators/:id after confirm', async () => {
    setupLibrary()
    const deleted = vi.fn()
    server.use(
      http.delete(apiPath(`/api/libraries/${LIBRARY_ID}/narrators/:id`), ({ params }) => {
        deleted(params.id)
        return HttpResponse.json({ updated: 1 })
      })
    )
    const { user } = renderWithProviders(<Page />)
    await screen.findByRole('link', { name: 'Ann Lee' })
    await user.click(screen.getAllByRole('button', { name: 'delete' })[1])
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to remove narrator "Ann Lee"?')
    expect(deleted).not.toHaveBeenCalled()
    act(() => useUiStore.getState().confirm?.callback(true))
    await waitFor(() => expect(deleted).toHaveBeenCalledWith('QW5uIExlZQ=='))
  })

  test('users without update permission get no edit controls', async () => {
    setupLibrary({ user: makeUser('guest') })
    renderWithProviders(<Page />)
    await screen.findByRole('link', { name: 'John Doe' })
    expect(screen.queryByRole('button', { name: 'edit' })).toBeNull()
  })
})
