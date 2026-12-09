import { configure, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RecentEpisode } from '@/api/types/podcasts'
import { makeEpisode, makePodcastItem } from '@/components/modals/podcast/test-fixtures'
import { bus } from '@/lib/bus'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

// The whole app renders (layout, lazy routes); a cold first render in a parallel run can take over the 1s default.
beforeAll(() => configure({ asyncUtilTimeout: 5000 }))
afterAll(() => configure({ asyncUtilTimeout: 1000 }))

const podcast = makePodcastItem().media
const recent = (id: string, publishedAt: number, extra: Partial<RecentEpisode> = {}): RecentEpisode => ({ ...makeEpisode(id, { title: `Title ${id}`, publishedAt, duration: 600, description: `<b>notes ${id}</b>` }), podcast, libraryId: 'lib1', ...extra })

function setup(episodes: RecentEpisode[], user = makeUser()) {
  useAppHandlers([makeLibrary('lib1', { mediaType: 'podcast' })])
  const requests: string[] = []
  server.use(http.get(apiPath('/api/libraries/lib1/recent-episodes'), ({ request }) => (requests.push(new URL(request.url).search), HttpResponse.json({ episodes, limit: 50, page: 0 }))))
  signIn(user)
  return { requests, user: userEvent.setup(), ...renderApp('/library/lib1/podcast/latest') }
}

describe('podcast latest page', () => {
  it('loads GET /api/libraries/:id/recent-episodes?limit=50&page=0 and lists them with their show notes', async () => {
    const { requests } = setup([recent('ep1', 2000), recent('ep2', 1000)])
    expect(await screen.findByText('Title ep1')).toBeInTheDocument()
    expect(requests).toEqual(['?limit=50&page=0'])
    expect(screen.getByText('notes ep1').tagName).toBe('B')
    expect(screen.getAllByText('10 min')).toHaveLength(2)
  })

  it('shows the empty message', async () => {
    setup([])
    expect(await screen.findByText('No Episodes')).toBeInTheDocument()
  })

  it('a book library redirects to the library home', async () => {
    useAppHandlers([makeLibrary('lib1', { mediaType: 'book' })])
    signIn()
    const { router } = renderApp('/library/lib1/podcast/latest')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  it('play emits play-item with this and newer episodes queued; pause while it streams', async () => {
    const play = vi.fn()
    const pause = vi.fn()
    const offs = [bus.on('play-item', play), bus.on('pause-item', pause)]
    const { user } = setup([recent('ep1', 2000), recent('ep2', Date.UTC(2024, 0, 15))])
    await screen.findByText('Title ep2')
    await user.click(screen.getAllByRole('button', { name: /10 min/ })[1])
    expect(play).toHaveBeenCalledTimes(1)
    const req = play.mock.calls[0][0]
    expect(req.libraryItemId).toBe('li1')
    expect(req.episodeId).toBe('ep2')
    expect(req.queueItems.map((q: { episodeId: string }) => q.episodeId)).toEqual(['ep2', 'ep1'])
    expect(req.queueItems[0]).toEqual({ libraryItemId: 'li1', libraryId: 'lib1', episodeId: 'ep2', title: 'Title ep2', subtitle: 'The Show', caption: 'Published 01/15/2024', duration: 600, coverPath: null })

    usePlayerStore.setState({ streamLibraryItem: makePodcastItem(), streamEpisodeId: 'ep2', isPlaying: true })
    await user.click(await screen.findByRole('button', { name: /Streaming/ }))
    expect(pause).toHaveBeenCalledTimes(1)
    offs.forEach((off) => off())
  })

  it('mark finished: PATCH /api/me/progress/:itemId/:episodeId; with progress it asks first', async () => {
    const bodies: { url: string; body: unknown }[] = []
    server.use(http.patch(apiPath('/api/me/progress/li1/:ep'), async ({ request, params }) => (bodies.push({ url: params.ep as string, body: await request.json() }), HttpResponse.json({}))))
    const progress = { id: 'p', userId: 'root-id', libraryItemId: 'li1', episodeId: 'ep2', mediaItemId: 'ep2', mediaItemType: 'podcastEpisode' as const, duration: 600, progress: 0.5, currentTime: 300, isFinished: false, hideFromContinueListening: false, ebookLocation: null, ebookProgress: null, lastUpdate: 0, startedAt: 0, finishedAt: null }
    const { user } = setup([recent('ep1', 2000), recent('ep2', 1000)], makeUser('root', { mediaProgress: [progress] }))
    await screen.findByText('Title ep1')
    expect(screen.getByRole('button', { name: /5 min left/ })).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'Mark as Finished' })
    await user.click(buttons[0])
    await waitFor(() => expect(bodies).toEqual([{ url: 'ep1', body: { isFinished: true } }]))
    await user.click(buttons[1])
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to mark "Title ep2" as finished?')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ url: 'ep2', body: { isFinished: true } })
  })
})
