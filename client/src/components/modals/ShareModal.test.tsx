import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import type { MediaItemShare } from '@/api/types/misc'
import { routerBasePath } from '@/config'
import * as clipboard from '@/lib/clipboard'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { ShareModal } from './ShareModal'

const libraryItem = { id: 'li1', libraryId: 'lib1', mediaType: 'book', media: { id: 'book1', metadata: { title: 'Book One' } } } as unknown as LibraryItem
const share: MediaItemShare = { id: 'sh1', mediaItemId: 'book1', mediaItemType: 'book', slug: 'abc', expiresAt: null, createdAt: '', updatedAt: '', isDownloadable: true }

function open(current: MediaItemShare | null) {
  act(() => useUiStore.getState().openGlobalModal({ kind: 'share', libraryItem, share: current }))
}

test('create posts the legacy body to /api/share/mediaitem and shows the share', async () => {
  signIn(makeUser('root'))
  const body = vi.fn()
  server.use(
    http.post(routerBasePath + '/api/share/mediaitem', async ({ request }) => {
      const json = (await request.json()) as Record<string, unknown>
      body(json)
      return HttpResponse.json({ ...share, slug: json.slug, isDownloadable: false })
    })
  )
  const { user } = renderWithProviders(<ShareModal />)
  open(null)

  const slugInput = await screen.findByDisplayValue(/^[\w-]{10}$/)
  await user.clear(slugInput)
  await user.type(slugInput, 'my-slug')
  expect(screen.getByText(`${window.origin}${routerBasePath}/share/my-slug`).tagName).toBe('STRONG')
  await user.click(screen.getByRole('button', { name: 'Share' }))
  await waitFor(() => expect(body).toHaveBeenCalledWith({ slug: 'my-slug', mediaItemType: 'book', mediaItemId: 'book1', expiresAt: 0, isDownloadable: false }))
  expect(await screen.findByDisplayValue(`${window.origin}${routerBasePath}/share/my-slug`)).toBeInTheDocument()
  expect(screen.getByText('Permanent')).toBeInTheDocument()
})

test('a duration sets expiresAt; the slug is escaped in the preview', async () => {
  signIn(makeUser('root'))
  const body = vi.fn()
  server.use(
    http.post(routerBasePath + '/api/share/mediaitem', async ({ request }) => {
      body(await request.json())
      return HttpResponse.json(share)
    })
  )
  const { user, container } = renderWithProviders(<ShareModal />)
  open(null)
  const slugInput = await screen.findByDisplayValue(/^[\w-]{10}$/)
  await user.clear(slugInput)
  await user.type(slugInput, '<img>')
  expect(container.ownerDocument.querySelector('strong img')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'add' }))
  const before = Date.now()
  await user.click(screen.getByRole('button', { name: 'Share' }))
  await waitFor(() => expect(body).toHaveBeenCalled())
  const { expiresAt } = body.mock.calls[0][0] as { expiresAt: number }
  expect(expiresAt).toBeGreaterThanOrEqual(before + 60_000)
  expect(expiresAt).toBeLessThan(before + 70_000)
})

test('an existing share: copy uses copyToClipboard; delete calls DELETE /api/share/mediaitem/:id', async () => {
  signIn(makeUser('root'))
  const copy = vi.spyOn(clipboard, 'copyToClipboard').mockResolvedValue(true)
  const deleted = vi.fn()
  server.use(
    http.delete(routerBasePath + '/api/share/mediaitem/sh1', () => {
      deleted()
      return HttpResponse.json({})
    })
  )
  const { user } = renderWithProviders(<ShareModal />)
  open(share)

  const url = `${window.origin}${routerBasePath}/share/abc`
  expect(await screen.findByDisplayValue(url)).toBeInTheDocument()
  expect(screen.getByText('Downloadable')).toBeInTheDocument()
  await user.click(screen.getByText('content_copy'))
  expect(copy).toHaveBeenCalledWith(url)

  await user.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(deleted).toHaveBeenCalled())
  expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument()
})
