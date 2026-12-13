import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EditEpisode } from './EditEpisode'
import { makeEpisode, makeFeedEpisode, makePodcastItem } from './test-fixtures'

const episodes = [makeEpisode('ep1', { title: 'First' }), makeEpisode('ep2', { title: 'Second', enclosure: { url: 'https://cdn.example/2.mp3' } }), makeEpisode('ep3', { title: 'Third' })]

function episodeHandlers() {
  const fetched: string[] = []
  server.use(
    http.get(apiPath('/api/podcasts/li1/episode/:id'), ({ params }) => {
      fetched.push(params.id as string)
      return HttpResponse.json(episodes.find((e) => e.id === params.id))
    })
  )
  return fetched
}

function open(episodeId = 'ep2', tab: 'details' | 'match' = 'details', metadata = {}) {
  const libraryItem = makePodcastItem(episodes, metadata)
  useUiStore.getState().setEpisodeTableEpisodeIds(['ep1', 'ep2', 'ep3'])
  const r = renderWithProviders(<EditEpisode />)
  act(() => useUiStore.getState().openGlobalModal({ kind: 'editEpisode', libraryItem, episode: episodes.find((e) => e.id === episodeId)!, tab }))
  return r
}

describe('EditEpisode', () => {
  it('loads the full episode and saves changed fields: PATCH /api/podcasts/:id/episode/:episodeId', async () => {
    const fetched = episodeHandlers()
    let body: unknown = null
    server.use(http.patch(apiPath('/api/podcasts/li1/episode/ep2'), async ({ request }) => ((body = await request.json()), HttpResponse.json(makePodcastItem(episodes)))))
    const success = vi.spyOn(toast, 'success')
    const { user } = open()
    const title = await screen.findByDisplayValue('Second')
    expect(fetched).toEqual(['ep2'])
    expect(screen.getByDisplayValue('https://cdn.example/2.mp3')).toBeInTheDocument()
    await user.clear(title)
    await user.type(title, 'Renamed')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    await waitFor(() => expect(success).toHaveBeenCalledWith('Item updated'))
    expect(body).toEqual({ title: 'Renamed' })
    expect(useUiStore.getState().modals.editEpisode).toBeDefined()
  })

  it('save with nothing changed toasts and sends nothing; Save & Close closes after saving', async () => {
    episodeHandlers()
    let patched = 0
    server.use(http.patch(apiPath('/api/podcasts/li1/episode/ep2'), () => (patched++, HttpResponse.json(makePodcastItem(episodes)))))
    const info = vi.spyOn(toast, 'info')
    const { user } = open()
    const title = await screen.findByDisplayValue('Second')
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    expect(info).toHaveBeenCalledWith('No updates necessary')
    await user.type(title, '!')
    await user.click(screen.getByRole('button', { name: 'Save & Close' }))
    await waitFor(() => expect(useUiStore.getState().modals.editEpisode).toBeUndefined())
    expect(patched).toBe(1)
  })

  it('prev/next follow episodeTableEpisodeIds and fetch that episode', async () => {
    const fetched = episodeHandlers()
    const { user } = open()
    await screen.findByDisplayValue('Second')
    await user.click(screen.getByText('arrow_forward_ios'))
    expect(await screen.findByDisplayValue('Third')).toBeInTheDocument()
    expect(useUiStore.getState().modals.editEpisode?.episode.id).toBe('ep3')
    expect(screen.getByText('arrow_forward_ios')).not.toBeVisible()
    await user.click(screen.getByText('arrow_back_ios'))
    expect(await screen.findByDisplayValue('Second')).toBeInTheDocument()
    expect(fetched).toEqual(['ep2', 'ep3', 'ep2'])
  })

  it('an updated episode in the slot (socket item_updated) resets the form to it', async () => {
    episodeHandlers()
    const { user } = open()
    const title = await screen.findByDisplayValue('Second')
    await user.type(title, ' draft')
    const slot = useUiStore.getState().modals.editEpisode!
    act(() => useUiStore.getState().openGlobalModal({ ...slot, episode: { ...slot.episode, title: 'Second (updated)' } }))
    expect(await screen.findByDisplayValue('Second (updated)')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Second draft')).not.toBeInTheDocument()
  })

  it('an incomplete publish date is refused before any request', async () => {
    episodeHandlers()
    let patched = 0
    server.use(http.patch(apiPath('/api/podcasts/li1/episode/ep2'), () => (patched++, HttpResponse.json(makePodcastItem(episodes)))))
    const error = vi.spyOn(toast, 'error')
    const { user, container } = open()
    await screen.findByDisplayValue('Second')
    const pubDate = container.ownerDocument.querySelector('input[type=datetime-local]') as HTMLInputElement
    // jsdom has no partial date entry: the browser reports one as an empty value with validity.badInput
    Object.defineProperty(pubDate, 'validity', { value: { ...pubDate.validity, badInput: true } })
    await user.type(pubDate, '2024-01-01T10:00')
    await user.clear(pubDate)
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0])
    expect(error).toHaveBeenCalledWith('Date and time is invalid or incomplete')
    expect(patched).toBe(0)
  })

  it('match tab searches GET /api/podcasts/:id/search-episode?title= and applies the picked episode', async () => {
    episodeHandlers()
    const searched: string[] = []
    let body: unknown = null
    const match = makeFeedEpisode('https://cdn.example/2.mp3', { title: 'Second (feed)', subtitle: 'sub', pubDate: 'Mon, 01 Jan 2024 00:00:00 +0000', publishedAt: 1704067200000, episode: '2' })
    server.use(
      http.get(apiPath('/api/podcasts/li1/search-episode'), ({ request }) => (searched.push(new URL(request.url).searchParams.get('title') ?? ''), HttpResponse.json({ episodes: [{ episode: match, levenshtein: 1 }] }))),
      http.patch(apiPath('/api/podcasts/li1/episode/ep2'), async ({ request }) => ((body = await request.json()), HttpResponse.json(makePodcastItem(episodes))))
    )
    const { user } = open('ep2', 'match')
    const input = await screen.findByDisplayValue('Second')
    await user.type(input, ' & more')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await user.click(await screen.findByText('Second (feed)'))
    await waitFor(() => expect(body).not.toBeNull())
    expect(searched).toEqual(['Second & more'])
    expect(body).toEqual({ title: 'Second (feed)', subtitle: 'sub', episode: '2', pubDate: 'Mon, 01 Jan 2024 00:00:00 +0000', publishedAt: 1704067200000 })
    await waitFor(() => expect(useUiStore.getState().modals.editEpisode?.tab).toBe('details'))
  })

  it('match tab without a feed URL shows the alert', async () => {
    episodeHandlers()
    open('ep2', 'match', { feedUrl: null })
    expect(await screen.findByText('Podcast has no RSS feed url to use for matching')).toBeInTheDocument()
  })
})
