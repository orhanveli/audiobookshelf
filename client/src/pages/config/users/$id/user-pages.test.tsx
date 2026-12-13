import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { UserPage } from './index'
import { UserSessionsPage } from './sessions'

const user = {
  id: 'u2',
  username: 'bob',
  type: 'user',
  token: 'legacy-token-123',
  mediaProgress: [
    { id: 'p1', libraryItemId: 'li1', progress: 0.5, lastUpdate: 5, startedAt: 1, displayTitle: 'Half Book', isFinished: false },
    { id: 'p2', libraryItemId: 'li2', progress: 1, lastUpdate: 9, startedAt: 1, displayTitle: 'Done Book', isFinished: true }
  ]
}
const session = (n: number) => ({ id: `s${n}`, displayTitle: `Title ${n}`, displayAuthor: 'Au', libraryItemId: 'li1', episodeId: null, currentTime: 65, timeListening: 30, updatedAt: 1000, playMethod: 0, deviceInfo: null })

function handlers(sessionsPage = { sessions: [session(1)], total: 11, numPages: 2, page: 0 }) {
  const urls: string[] = []
  server.use(
    http.get(apiPath('/api/users/u2'), () => HttpResponse.json(user)),
    http.get(apiPath('/api/users/u2/listening-sessions'), ({ request }) => {
      urls.push(new URL(request.url).search)
      const page = Number(new URL(request.url).searchParams.get('page'))
      return HttpResponse.json({ ...sessionsPage, page })
    }),
    http.get(apiPath('/api/users/u2/listening-stats'), () => HttpResponse.json({ totalTime: 3600, today: 60 }))
  )
  return urls
}

describe('config/users/$id', () => {
  it('shows stats, the legacy token and progress rows newest first', async () => {
    const urls = handlers()
    renderWithProviders(<UserPage id="u2" />)
    expect(await screen.findByText('bob')).toBeInTheDocument()
    expect(screen.getByDisplayValue('legacy-token-123')).toHaveAttribute('readonly')
    const rows = await screen.findAllByRole('row')
    expect(rows[1]).toHaveTextContent('Done Book')
    expect(rows[2]).toHaveTextContent('Half Book')
    expect(await screen.findByText('11 Listening Sessions')).toBeInTheDocument()
    expect(urls).toEqual(['?page=0&itemsPerPage=10'])
  })
})

describe('config/users/$id/sessions', () => {
  it('pages through GET /api/users/:id/listening-sessions', async () => {
    const urls = handlers()
    const { user: u } = renderWithProviders(<UserSessionsPage id="u2" />)
    expect(await screen.findByText('Title 1')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Next page' }))
    await waitFor(() => expect(urls).toContain('?page=1&itemsPerPage=10'))
    expect(await screen.findByText('Page 2 of 2')).toBeInTheDocument()
  })

  it('clicking the time asks, then plays the item from that time', async () => {
    handlers()
    server.use(http.get(apiPath('/api/items/li1'), () => HttpResponse.json({ id: 'li1', libraryId: 'l1', media: { duration: 100, coverPath: null, metadata: { title: 'Title 1', authors: [{ name: 'Au' }] } } })))
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user: u } = renderWithProviders(<UserSessionsPage id="u2" />)
    await u.click(await screen.findByText('1:05'))
    await waitFor(() => expect(useUiStore.getState().confirm).not.toBeNull())
    expect(useUiStore.getState().confirm?.message).toBe('Start playback for "Title 1" at 1:05?')
    useUiStore.getState().confirm?.callback(true)
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ libraryItemId: 'li1', episodeId: null, startTime: 65, queueItems: [expect.objectContaining({ title: 'Title 1', subtitle: 'Au' })] }))
    off()
  })
})
