import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import type { ItunesPodcast, PodcastFeed } from '@/api/types/podcasts'
import { makeFeedEpisode, makePodcastItem } from '@/components/modals/podcast/test-fixtures'
import { toast } from '@/lib/toast'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

const itunes = (id: number, title: string, extra: Partial<ItunesPodcast> = {}): ItunesPodcast => ({ id, artistId: 9, title, artistName: 'Artist', description: 'Desc', descriptionPlain: 'Desc', releaseDate: '2024-01-01', genres: ['News', 'Tech'], cover: null, trackCount: 12, feedUrl: `https://feeds.example/${id}.xml`, pageUrl: `https://itunes.example/${id}`, explicit: false, ...extra })
const feed: PodcastFeed = { metadata: { image: null, categories: ['Comedy'], feedUrl: 'https://feeds.example/rss', description: '<p>x</p>', descriptionPlain: 'Feed description', type: 'serial', title: 'Feed Title', language: 'en', explicit: 'yes', author: 'Feed Author' }, episodes: [makeFeedEpisode('https://cdn.example/1.mp3')] }
const library = makeLibrary('lib1', { mediaType: 'podcast', folders: [{ id: 'fold1', fullPath: '/podcasts', libraryId: 'lib1' } as never], settings: { coverAspectRatio: 1, podcastSearchRegion: 'de' } as never })

/** The search input once the page is up and the podcast titles have loaded (it is disabled while processing). */
async function searchInput() {
  const input = await screen.findByPlaceholderText('Enter search term or RSS feed URL')
  await waitFor(() => expect(input).toBeEnabled())
  return input
}

async function fileInput(container: HTMLElement) {
  await searchInput()
  return container.querySelector('input[type=file]') as HTMLInputElement
}

function setup() {
  useAppHandlers([library])
  const calls: { search: string[]; feeds: unknown[]; created: unknown[] } = { search: [], feeds: [], created: [] }
  server.use(
    http.get(apiPath('/api/libraries/lib1/podcast-titles'), () => HttpResponse.json({ podcasts: [{ title: 'Known Show', itunesId: null, libraryItemId: 'known-li' }] })),
    http.get(apiPath('/api/search/podcast'), ({ request }) => {
      calls.search.push(new URL(request.url).search)
      return HttpResponse.json([itunes(1, 'Fresh Show'), itunes(2, 'known show'), itunes(3, 'No Feed', { feedUrl: null })])
    }),
    http.post(apiPath('/api/podcasts/feed'), async ({ request }) => (calls.feeds.push(await request.json()), HttpResponse.json({ podcast: feed }))),
    http.post(apiPath('/api/podcasts'), async ({ request }) => (calls.created.push(await request.json()), HttpResponse.json({ id: 'new-li' }))),
    // The item page the search navigates to (Task 5)
    http.get(apiPath('/api/items/:id'), ({ params }) => HttpResponse.json({ ...makePodcastItem(), id: params.id }))
  )
  signIn()
  return { calls, user: userEvent.setup(), ...renderApp('/library/lib1/podcast/search') }
}

describe('podcast search page', () => {
  it('non-admins are sent to the library home', async () => {
    useAppHandlers([library])
    signIn(makeUser('user'))
    const { router } = renderApp('/library/lib1/podcast/search')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  it('a book library sends admins to the library home', async () => {
    useAppHandlers([makeLibrary('lib1', { mediaType: 'book' })])
    signIn()
    const { router } = renderApp('/library/lib1/podcast/search')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  it('a term searches GET /api/search/podcast?term=&country= and flags podcasts already in the library', async () => {
    const { user, calls } = setup()
    await user.type(await searchInput(), 'news & more')
    await user.click(screen.getAllByRole('button', { name: 'Submit' })[0])
    expect(await screen.findByText('Fresh Show')).toBeInTheDocument()
    expect(calls.search).toEqual(['?term=news+%26+more&country=de'])
    expect(screen.queryByText('No Feed')).not.toBeInTheDocument()
    expect(screen.getByText('known show').parentElement?.textContent).toContain('check_circle')
    expect(screen.getByText('Fresh Show').parentElement?.textContent).not.toContain('check_circle')
    expect(screen.getAllByText('News, Tech')).toHaveLength(2)
    expect(screen.getAllByText('12 Episodes')).toHaveLength(2)
  })

  it('no results says so', async () => {
    const { user } = setup()
    server.use(http.get(apiPath('/api/search/podcast'), () => HttpResponse.json([])))
    await user.type(await searchInput(), 'zzz')
    await user.click(screen.getAllByRole('button', { name: 'Submit' })[0])
    expect(await screen.findByText('No podcasts found')).toBeInTheDocument()
  })

  it('a result already in the library opens its item page', async () => {
    const { user, router } = setup()
    await user.type(await searchInput(), 'known')
    await user.click(screen.getAllByRole('button', { name: 'Submit' })[0])
    await user.click((await screen.findByText('known show')).closest('.cursor-pointer') as HTMLElement)
    await waitFor(() => expect(router.state.location.pathname).toBe('/item/known-li'))
  })

  it('a URL posts POST /api/podcasts/feed and the new podcast modal creates it: POST /api/podcasts with the legacy body', async () => {
    const success = vi.spyOn(toast, 'success')
    const { user, calls, router } = setup()
    await user.type(await searchInput(), 'https://feeds.example/rss')
    await user.click(screen.getAllByRole('button', { name: 'Submit' })[0])
    const dialog = await screen.findByRole('dialog', { name: 'Feed Title' })
    expect(calls.feeds).toEqual([{ rssFeed: 'https://feeds.example/rss' }])
    expect(calls.search).toEqual([])
    expect(screen.getByDisplayValue('/podcasts/Feed Title')).toBeInTheDocument()
    const title = screen.getByDisplayValue('Feed Title')
    await user.clear(title)
    await user.type(title, 'My: Show?')
    expect(screen.getByDisplayValue('/podcasts/My - Show')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Auto Download Episodes' }))
    await user.click(dialog.querySelector('button.bg-success') as HTMLElement)
    await waitFor(() => expect(router.state.location.pathname).toBe('/item/new-li'))
    expect(success).toHaveBeenCalledWith('Podcast created successfully')
    expect(calls.created).toEqual([
      {
        path: '/podcasts/My - Show',
        folderId: 'fold1',
        libraryId: 'lib1',
        media: {
          metadata: { title: 'My: Show?', author: 'Feed Author', description: 'Feed description', releaseDate: '', genres: ['Comedy'], feedUrl: 'https://feeds.example/rss', imageUrl: '', itunesPageUrl: '', itunesId: '', itunesArtistId: '', language: 'en', explicit: true, type: 'serial' },
          autoDownloadEpisodes: true
        }
      }
    ])
  })

  it.each([
    ['Yes', true],
    [' TRUE ', true],
    ['no', false],
    ['clean', false]
  ])('a feed with itunes:explicit %j presets Explicit as %s', async (explicit, checked) => {
    const { user } = setup()
    server.use(http.post(apiPath('/api/podcasts/feed'), () => HttpResponse.json({ podcast: { ...feed, metadata: { ...feed.metadata, explicit } } })))
    await user.type(await searchInput(), 'https://feeds.example/rss')
    await user.click(screen.getAllByRole('button', { name: 'Submit' })[0])
    await screen.findByRole('dialog', { name: 'Feed Title' })
    const box = screen.getByRole('checkbox', { name: 'Explicit' })
    if (checked) expect(box).toBeChecked()
    else expect(box).not.toBeChecked()
  })

  it('OPML upload parses POST /api/podcasts/opml/parse and the OPML modal creates: POST /api/podcasts/opml/create', async () => {
    let parsed: unknown = null
    let created: unknown = null
    const { user, container } = setup()
    server.use(
      http.post(apiPath('/api/podcasts/opml/parse'), async ({ request }) => ((parsed = await request.json()), HttpResponse.json({ feeds: [{ title: 'One', feedUrl: 'https://a.example/1' }, { feedUrl: 'https://a.example/2' }] }))),
      http.post(apiPath('/api/podcasts/opml/create'), async ({ request }) => ((created = await request.json()), HttpResponse.json({})))
    )
    const opml = '<opml version="1.0"><body><outline text="One" xmlUrl="https://a.example/1" /></body></opml>'
    await user.upload(await fileInput(container), new File([opml], 'feeds.opml', { type: 'text/xml' }))
    const dialog = await screen.findByRole('dialog', { name: 'OPML Feeds' })
    expect(parsed).toEqual({ opmlText: opml })
    expect(screen.getByText('https://a.example/2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add Podcasts' }))
    await waitFor(() => expect(created).toEqual({ feeds: ['https://a.example/1', 'https://a.example/2'], folderId: 'fold1', libraryId: 'lib1', autoDownloadEpisodes: false }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  })

  it('a file that is not OPML is rejected before any request', async () => {
    const error = vi.spyOn(toast, 'error')
    const { user, container } = setup()
    await user.upload(await fileInput(container), new File(['hello'], 'x.txt', { type: 'text/plain' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('Invalid OPML file <opml> tag not found OR an <outline> tag was not found'))
  })
})
