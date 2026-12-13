import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import type { Author } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { makeUser } from '@/test/app'
import { setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EditModal } from './EditModal'

const author: Author = { id: 'au1', asin: null, name: 'Author A', description: 'Desc', imagePath: '/metadata/au1.jpg', libraryId: 'lib1', addedAt: 0, updatedAt: 0 }

function open(a: Author = author) {
  act(() => useUiStore.getState().openGlobalModal({ kind: 'editAuthor', author: a }))
}

function patchReturns(result: Record<string, unknown>) {
  const bodies: unknown[] = []
  server.use(
    http.patch(apiPath('/api/authors/au1'), async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json(result)
    })
  )
  return bodies
}

describe('authors EditModal', () => {
  test('save sends only the changed keys and closes on updated', async () => {
    setupLibrary()
    const bodies = patchReturns({ author, updated: true })
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    open()
    expect(await screen.findByText('Update Author', { selector: 'p' })).toBeInTheDocument()
    const name = screen.getByDisplayValue('Author A')
    await user.clear(name)
    await user.type(name, 'Other Name')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies).toEqual([{ name: 'Other Name' }]))
    await waitFor(() => expect(useUiStore.getState().modals.editAuthor).toBeUndefined())
    expect(success).toHaveBeenCalledWith('Author updated')
  })

  test('a merge into an existing author toasts merged and closes', async () => {
    setupLibrary()
    patchReturns({ author, merged: true })
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    open()
    const name = await screen.findByDisplayValue('Author A')
    await user.clear(name)
    await user.type(name, 'Existing')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Author merged'))
    expect(useUiStore.getState().modals.editAuthor).toBeUndefined()
  })

  test('nothing changed: info toast, no request', async () => {
    setupLibrary()
    const bodies = patchReturns({})
    const info = vi.spyOn(toast, 'info')
    const { user } = renderWithProviders(<EditModal />)
    open()
    await screen.findByDisplayValue('Author A')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(info).toHaveBeenCalledWith('No updates necessary')
    expect(bodies).toEqual([])
  })

  test('quick match posts the name and the audible region and shows the matched author', async () => {
    setupLibrary({ library: { provider: 'audible.uk' } })
    let body: unknown
    server.use(
      http.post(apiPath('/api/authors/au1/match'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ updated: true, author: { ...author, name: 'Matched', imagePath: null } })
      })
    )
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    open()
    await screen.findByDisplayValue('Author A')
    await user.click(screen.getByRole('button', { name: 'Quick Match' }))
    await waitFor(() => expect(body).toEqual({ q: 'Author A', region: 'uk' }))
    expect(await screen.findByDisplayValue('Matched')).toBeInTheDocument()
    expect(success).toHaveBeenCalledWith('Author updated (no image found)')
  })

  test('remove image sends DELETE /image (delete permission)', async () => {
    setupLibrary()
    const deleted = vi.fn()
    server.use(http.delete(apiPath('/api/authors/au1/image'), () => (deleted(), HttpResponse.json({ author: { ...author, imagePath: null, updatedAt: 5 } }))))
    const success = vi.spyOn(toast, 'success')
    const { user } = renderWithProviders(<EditModal />)
    open()
    await user.click(await screen.findByText('delete'))
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    expect(success).toHaveBeenCalledWith('Author image removed')
  })

  test('image URL submit posts { url }; a non-http URL toasts', async () => {
    setupLibrary()
    let body: unknown
    server.use(
      http.post(apiPath('/api/authors/au1/image'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ author })
      })
    )
    const error = vi.spyOn(toast, 'error')
    const { user } = renderWithProviders(<EditModal />)
    open()
    const input = await screen.findByPlaceholderText('Image URL from the web')
    await user.type(input, 'ftp://x')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Invalid image URL')
    await user.clear(input)
    await user.type(input, 'https://img.example/a.jpg')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ url: 'https://img.example/a.jpg' }))
  })

  test('remove author confirms and sends DELETE; hidden without delete permission', async () => {
    setupLibrary()
    const deleted = vi.fn()
    server.use(http.delete(apiPath('/api/authors/au1'), () => (deleted(), HttpResponse.json({}))))
    const { user, unmount } = renderWithProviders(<EditModal />)
    open()
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to remove author "Author A"?')
    act(() => useUiStore.getState().confirm?.callback(true))
    await waitFor(() => expect(deleted).toHaveBeenCalled())
    await waitFor(() => expect(useUiStore.getState().modals.editAuthor).toBeUndefined())
    unmount()

    setupLibrary({ user: makeUser('user', { permissions: { download: true, update: true, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }) })
    renderWithProviders(<EditModal />)
    open()
    await screen.findByDisplayValue('Author A')
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.queryByText('delete')).toBeNull()
  })

  test('reopened for the same author object it keeps unsaved edits (legacy watch on the author reference)', async () => {
    setupLibrary()
    const { user } = renderWithProviders(<EditModal />)
    open()
    const name = await screen.findByDisplayValue('Author A')
    await user.clear(name)
    await user.type(name, 'Draft')
    act(() => useUiStore.getState().closeGlobalModal('editAuthor'))
    open()
    expect(await screen.findByDisplayValue('Draft')).toBeInTheDocument()
    act(() => useUiStore.getState().closeGlobalModal('editAuthor'))
    open({ ...author })
    expect(await screen.findByDisplayValue('Author A')).toBeInTheDocument()
  })
})
