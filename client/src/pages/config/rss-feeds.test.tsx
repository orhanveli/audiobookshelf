import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './rss-feeds'

const feed = {
  id: 'f1',
  slug: 'my-slug',
  entityType: 'libraryItem',
  entityId: 'li1',
  feedUrl: '/feed/my-slug',
  coverPath: null,
  updatedAt: 1000,
  meta: { title: 'Feed title', preventIndexing: true, ownerName: 'Owner', ownerEmail: null },
  episodes: [
    { id: 'e2', title: 'Second', pubDate: '2024-02-01' },
    { id: 'e3', title: 'Undated', pubDate: null },
    { id: 'e1', title: 'First', pubDate: '2024-01-01' }
  ]
}

function setup(feeds = [feed]) {
  let loads = 0
  server.use(http.get(apiPath('/api/feeds'), () => (loads++, HttpResponse.json({ feeds }))))
  const r = renderWithProviders(<Page />, { session: { user: { id: 'me', type: 'root', permissions: {} } as never, serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as never } })
  return { ...r, loads: () => loads }
}

describe('config/rss-feeds', () => {
  afterEach(() => vi.restoreAllMocks())

  it('lists feeds with type, episode count and logo fallback cover', async () => {
    setup()
    const row = (await screen.findByText('Feed title')).closest('tr') as HTMLElement
    expect(within(row).getByText('Item')).toBeInTheDocument()
    expect(within(row).getByText('3')).toBeInTheDocument()
    expect(within(row).getByRole('img')).toHaveAttribute('src', `${routerBasePath}/Logo.png`)
  })

  it('view modal shows the full feed URL with a copy button and episodes oldest first', async () => {
    const { user } = setup()
    await user.click(await screen.findByText('Feed title'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByDisplayValue(`${window.location.origin}${routerBasePath}/feed/my-slug`)).toHaveAttribute('readonly')
    expect(within(dialog).getByText('content_copy')).toBeInTheDocument()
    expect(within(dialog).getByText('Owner')).toBeInTheDocument()
    expect(
      within(dialog)
        .getAllByText(/^(First|Second|Undated)$/)
        .map((e) => e.textContent)
    ).toEqual(['First', 'Second', 'Undated'])
  })

  it('close: yesNo confirm, POST /api/feeds/:id/close, reloads the list', async () => {
    let closed = ''
    server.use(http.post(apiPath('/api/feeds/:id/close'), ({ params }) => ((closed = String(params.id)), HttpResponse.json({}))))
    const { user, loads } = setup()
    const row = (await screen.findByText('Feed title')).closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'delete' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const confirm = useUiStore.getState().confirm
    expect(confirm?.type).toBe('yesNo')
    confirm?.callback(true)
    await waitFor(() => expect(closed).toBe('f1'))
    await waitFor(() => expect(loads()).toBe(2))
  })
})
