import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import type { RssFeed, RssFeedEntity } from '@/api/types/misc'
import { routerBasePath } from '@/config'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { OpenCloseModal } from './OpenCloseModal'

const feed: RssFeed = { id: 'feed1', entityType: 'libraryItem', entityId: 'li1', feedUrl: '/feed/li1', meta: { preventIndexing: true, ownerName: 'Owner', ownerEmail: null } }

function open(entity: Partial<RssFeedEntity> = {}) {
  act(() => useUiStore.getState().openGlobalModal({ kind: 'rssFeed', entity: { id: 'li1', name: 'Book One', type: 'item' as RssFeedEntity['type'], feed: null, ...entity } }))
}

test('open posts the legacy body to /api/feeds/<type>/<id>/open and shows the feed', async () => {
  signIn(makeUser('root'))
  const body = vi.fn()
  server.use(
    http.post(routerBasePath + '/api/feeds/item/li1/open', async ({ request }) => {
      body(await request.json())
      return HttpResponse.json({ feed })
    })
  )
  const { user } = renderWithProviders(<OpenCloseModal />)
  open()

  expect(await screen.findByText('Open RSS Feed')).toBeInTheDocument()
  expect(screen.getByText(`Feed URL will be ${window.origin}${routerBasePath}/feed/li1`)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Open Feed' }))
  await waitFor(() => expect(body).toHaveBeenCalledWith({ serverAddress: window.origin, slug: 'li1', metadataDetails: { preventIndexing: true, ownerName: '', ownerEmail: '' } }))
  expect(await screen.findByText('RSS Feed is Open')).toBeInTheDocument()
  expect(screen.getByDisplayValue(`${window.origin}${routerBasePath}/feed/li1`)).toBeInTheDocument()
  expect(screen.getByText('Owner')).toBeInTheDocument()
})

test('an unsafe slug is replaced by its sanitized form with a warning instead of opening', async () => {
  signIn(makeUser('root'))
  const { user } = renderWithProviders(<OpenCloseModal />)
  open({ id: 'Li 1' })
  await user.click(await screen.findByRole('button', { name: 'Open Feed' }))
  expect(await screen.findByDisplayValue('li-1')).toBeInTheDocument()
})

test('close posts /api/feeds/:id/close and closes the modal', async () => {
  signIn(makeUser('root'))
  const closed = vi.fn()
  server.use(
    http.post(routerBasePath + '/api/feeds/feed1/close', () => {
      closed()
      return HttpResponse.json({})
    })
  )
  const { user } = renderWithProviders(<OpenCloseModal />)
  open({ feed })
  await user.click(await screen.findByRole('button', { name: 'Close Feed' }))
  await waitFor(() => expect(closed).toHaveBeenCalled())
  await waitFor(() => expect(useUiStore.getState().modals.rssFeed).toBeUndefined())
})

test('a user sees the open feed without the close button', async () => {
  signIn(makeUser('user'))
  renderWithProviders(<OpenCloseModal />)
  open({ feed })
  expect(await screen.findByText('RSS Feed is Open')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Close Feed', hidden: true })).not.toBeVisible()
})
