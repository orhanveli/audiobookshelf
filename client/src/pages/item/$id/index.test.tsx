import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ItemPageLibraryItem } from '@/api/types/item-page'
import type { EpisodeFeedProps } from '@/components/modals/podcast/EpisodeFeed'
import { routerBasePath } from '@/config'
import { bus } from '@/lib/bus'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

const episodeFeed = vi.hoisted(() => ({ props: null as EpisodeFeedProps | null }))
vi.mock('@/components/modals/podcast/EpisodeFeed', () => ({
  EpisodeFeed: (props: EpisodeFeedProps) => {
    episodeFeed.props = props
    return null
  }
}))

const fileMeta = (filename: string) => ({ filename, ext: '.mp3', path: `/books/${filename}`, relPath: filename, size: 1000, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 })

function makeBook(overrides: Partial<ItemPageLibraryItem> = {}, media: Record<string, unknown> = {}): ItemPageLibraryItem {
  return {
    id: 'li1',
    ino: '1',
    libraryId: 'lib1',
    folderId: 'f1',
    path: '/books/b',
    relPath: 'b',
    isFile: false,
    mtimeMs: 0,
    ctimeMs: 0,
    birthtimeMs: 0,
    addedAt: 0,
    updatedAt: 1,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    libraryFiles: [{ ino: 'f1', metadata: fileMeta('a.mp3'), addedAt: 0, updatedAt: 0, fileType: 'audio' }],
    media: {
      id: 'book1',
      libraryItemId: 'li1',
      coverPath: '/covers/b.jpg',
      tags: [],
      size: 1000,
      duration: 100,
      chapters: [],
      audioFiles: [],
      tracks: [{ index: 1, startOffset: 0, duration: 100, title: 'a', contentUrl: '/a', mimeType: 'audio/mpeg', metadata: fileMeta('a.mp3') }],
      metadata: { title: 'Book One', subtitle: null, authors: [{ id: 'au1', name: 'Author A' }], narrators: [], series: [{ id: 'se1', name: 'Saga', sequence: '2' }], genres: [], publishedYear: null, publishedDate: null, publisher: null, description: '<p>Desc</p>', isbn: null, asin: null, language: null, explicit: false, abridged: false },
      ...media
    } as ItemPageLibraryItem['media'],
    ...overrides
  } as ItemPageLibraryItem
}

function makePodcast(): ItemPageLibraryItem {
  const episode = (id: string, publishedAt: number) => ({ libraryItemId: 'pi1', podcastId: 'p1', id, index: null, season: null, episode: null, episodeType: null, title: `Episode ${id}`, subtitle: null, description: null, enclosure: null, guid: null, pubDate: 'x', chapters: [], audioFile: { duration: 60 }, publishedAt, addedAt: 0, updatedAt: 0, duration: 60 })
  return {
    ...makeBook({ id: 'pi1', mediaType: 'podcast', libraryFiles: [] }),
    mediaType: 'podcast',
    media: {
      id: 'pod1',
      libraryItemId: 'pi1',
      coverPath: null,
      tags: [],
      size: 0,
      autoDownloadEpisodes: false,
      autoDownloadSchedule: null,
      lastEpisodeCheck: 0,
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 0,
      episodes: [episode('e1', 1), episode('e2', 2)],
      metadata: { title: 'Pod', author: 'Host', description: null, releaseDate: null, genres: [], feedUrl: 'https://feed.example/rss', imageUrl: null, itunesPageUrl: null, itunesId: null, itunesArtistId: null, explicit: false, language: null, type: 'episodic' }
    },
    episodeDownloadsQueued: [{ id: 'd1', episodeDisplayTitle: 'Next', url: 'u', libraryItemId: 'pi1', libraryId: 'lib1', isFinished: false, failed: false, startedAt: null, createdAt: 0, finishedAt: null, podcastTitle: 'Pod' }]
  } as unknown as ItemPageLibraryItem
}

function serveItem(item: ItemPageLibraryItem) {
  const requests: string[] = []
  server.use(
    http.get(routerBasePath + `/api/items/${item.id}`, ({ request }) => {
      requests.push(new URL(request.url).search)
      return HttpResponse.json(item)
    })
  )
  return requests
}

function confirmPrompt(confirmed = true, checkbox?: boolean) {
  const options = useUiStore.getState().confirm
  if (!options) throw new Error('no confirm prompt')
  act(() => options.callback(confirmed, checkbox))
  return options
}

beforeEach(() => {
  useAppHandlers()
  episodeFeed.props = null
})

describe('book', () => {
  test('loads the item with the legacy params; play emits play-item with the legacy queue item; streaming shows Playing', async () => {
    signIn(makeUser('root'))
    const requests = serveItem(makeBook())
    const play = vi.fn()
    const off = bus.on('play-item', play)
    renderApp('/item/li1')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Book One' })).toBeInTheDocument()
    expect(requests).toEqual(['?expanded=1&include=downloads%2Crssfeed%2Cshare'])
    await user.click(screen.getByRole('button', { name: /^Play$/ }))
    expect(play).toHaveBeenCalledWith({ libraryItemId: 'li1', episodeId: null, startTime: undefined, queueItems: [{ libraryItemId: 'li1', libraryId: 'lib1', episodeId: null, title: 'Book One', subtitle: 'Author A', caption: '', duration: 100, coverPath: '/covers/b.jpg' }] })
    off()

    act(() => usePlayerStore.setState({ streamLibraryItem: makeBook() }))
    expect(await screen.findByRole('button', { name: 'Playing' })).toBeDisabled()
  })

  test('mark finished patches the progress; discard progress deletes it after confirming', async () => {
    const progress = { id: 'mp1', userId: 'root-id', libraryItemId: 'li1', episodeId: null, mediaItemId: 'book1', mediaItemType: 'book' as const, duration: 100, progress: 0.5, currentTime: 50, isFinished: false, hideFromContinueListening: false, ebookLocation: null, ebookProgress: null, lastUpdate: 0, startedAt: 0, finishedAt: null }
    signIn(makeUser('root', { mediaProgress: [progress] }))
    serveItem(makeBook())
    const calls: { method: string; url: string; body?: unknown }[] = []
    server.use(
      http.patch(routerBasePath + '/api/me/progress/:id', async ({ request }) => {
        calls.push({ method: 'PATCH', url: new URL(request.url).pathname, body: await request.json() })
        return HttpResponse.json({})
      }),
      http.delete(routerBasePath + '/api/me/progress/:id', ({ request }) => {
        calls.push({ method: 'DELETE', url: new URL(request.url).pathname })
        return HttpResponse.json({})
      })
    )
    renderApp('/item/li1')
    const user = userEvent.setup()

    expect(await screen.findByText('Your Progress: 50%')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mark as Finished' }))
    // In progress: asks first
    expect(confirmPrompt().message).toBe('Are you sure you want to mark "Book One" as finished?')
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: `${routerBasePath}/api/me/progress/li1`, body: { isFinished: true } }]))

    await user.click(screen.getByText(''))
    expect(confirmPrompt().message).toBe('Are you sure you want to reset your progress?')
    await waitFor(() => expect(calls[1]).toEqual({ method: 'DELETE', url: `${routerBasePath}/api/me/progress/mp1` }))
  })

  test('delete (hard) deletes after confirming and goes to the library', async () => {
    signIn(makeUser('root'))
    serveItem(makeBook())
    const deleted = vi.fn()
    server.use(
      http.delete(routerBasePath + '/api/items/li1', ({ request }) => {
        deleted(new URL(request.url).search)
        return HttpResponse.json({})
      })
    )
    const { router } = renderApp('/item/li1')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const options = confirmPrompt(true, true)
    expect(options).toMatchObject({ message: 'This will delete the library item from the database and your file system. Are you sure?', checkboxLabel: 'Delete from file system (uncheck to only remove from database)', checkboxDefaultValue: true })
    await waitFor(() => expect(deleted).toHaveBeenCalledWith('?hard=1'))
    expect(localStorage.getItem('softDeleteDefault')).toBe('0')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  test('send ebook to device confirms, then posts the legacy payload', async () => {
    signIn(makeUser('root'))
    useSession.setState({ ereaderDevices: [{ name: 'Kindle', email: 'k@example.com', availabilityOption: 'userOrUp' }] })
    serveItem(makeBook({}, { ebookFile: { ino: 'e1', metadata: fileMeta('b.epub'), ebookFormat: 'epub' } }))
    const sent = vi.fn()
    server.use(
      http.post(routerBasePath + '/api/emails/send-ebook-to-device', async ({ request }) => {
        sent(await request.json())
        return HttpResponse.json({})
      })
    )
    renderApp('/item/li1')
    const user = userEvent.setup()

    expect(await screen.findByRole('button', { name: /Read/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Send Ebook to...' }))
    const kindle = await screen.findByRole('menuitem', { name: 'Kindle' })
    kindle.focus()
    await user.keyboard('{Enter}')
    expect(confirmPrompt().message).toBe('Are you sure you want to send epub ebook "Book One" to device "Kindle"?')
    await waitFor(() => expect(sent).toHaveBeenCalledWith({ libraryItemId: 'li1', deviceName: 'Kindle' }))
  })

  test('detail filter links carry the base64 encoded once, as legacy', async () => {
    signIn(makeUser('root'))
    serveItem(makeBook({}, { metadata: { ...makeBook().media.metadata, narrators: ['Anna', 'a~~~b', 'a???b'] } }))
    renderApp('/item/li1')

    // Legacy's URLs had %3D, %2B and %2F, not %253D, %252B and %252F
    const href = (filter: string) => `${routerBasePath}/library/lib1/bookshelf?filter=narrators.${filter}`
    // base64('Anna') = 'QW5uYQ=='
    expect(await screen.findByRole('link', { name: 'Anna' })).toHaveAttribute('href', href('QW5uYQ%3D%3D'))
    // base64('a~~~b') = 'YX5+fmI='
    expect(screen.getByRole('link', { name: 'a~~~b' })).toHaveAttribute('href', href('YX5%2BfmI%3D'))
    // base64('a???b') = 'YT8/P2I='
    expect(screen.getByRole('link', { name: 'a???b' })).toHaveAttribute('href', href('YT8%2FP2I%3D'))
  })

  test('root gets the full legacy menu for a book with tracks', async () => {
    signIn(makeUser('root'))
    serveItem(makeBook())
    renderApp('/item/li1')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Book One' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More' }))
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['Collections', 'Your Playlists', 'Open RSS Feed', 'Download', 'Share', 'Delete'])
  })

  test('a guest sees no edit, finished-only actions and no delete', async () => {
    signIn(makeUser('guest', { permissions: { download: false, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    serveItem(makeBook())
    renderApp('/item/li1')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Book One' })).toBeInTheDocument()
    // Only the cover's edit button (shown to everyone in legacy), not the item edit button
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Mark as Finished' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More' }))
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['Your Playlists'])
  })

  test('socket item_updated for this item re-renders the title (through the global handler)', async () => {
    signIn(makeUser('root'))
    serveItem(makeBook())
    renderApp('/item/li1')
    expect(await screen.findByRole('heading', { name: 'Book One' })).toBeInTheDocument()
    const updated = makeBook({}, { metadata: { ...makeBook().media.metadata, title: 'Book Renamed' } })
    // Other components listen too (the item edit modal); re-send until the global handler is subscribed.
    await waitFor(() => {
      sockets.at(-1)?.trigger('item_updated', updated)
      expect(screen.getByRole('heading', { name: 'Book Renamed' })).toBeInTheDocument()
    })
  })
})

describe('podcast', () => {
  test('find episodes posts the feed URL and opens EpisodeFeed with the result; clearing the queue calls clear-queue', async () => {
    signIn(makeUser('root'))
    serveItem(makePodcast())
    const feedBody = vi.fn()
    const cleared = vi.fn()
    const feedEpisodes = [{ title: 'New', subtitle: '', description: '' }]
    server.use(
      http.post(routerBasePath + '/api/podcasts/feed', async ({ request }) => {
        feedBody(await request.json())
        return HttpResponse.json({ podcast: { episodes: feedEpisodes } })
      }),
      http.get(routerBasePath + '/api/podcasts/pi1/clear-queue', () => {
        cleared()
        return HttpResponse.json({})
      })
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderApp('/item/pi1')
    const user = userEvent.setup()

    expect(await screen.findByText('Host', { exact: false })).toBeInTheDocument()
    expect(episodeFeed.props?.open).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Find Episodes' }))
    await waitFor(() => expect(episodeFeed.props?.open).toBe(true))
    expect(feedBody).toHaveBeenCalledWith({ rssFeed: 'https://feed.example/rss' })
    expect(episodeFeed.props?.episodes).toEqual(feedEpisodes)
    expect(episodeFeed.props?.downloadQueue).toHaveLength(1)

    await user.click(screen.getByText('close', { selector: 'span.hover\\:text-error' }))
    await waitFor(() => expect(cleared).toHaveBeenCalled())
  })

  test('play starts the first unfinished episode of the table with the unfinished rest queued', async () => {
    const finished = (episodeId: string) => ({ id: `mp-${episodeId}`, userId: 'root-id', libraryItemId: 'pi1', episodeId, mediaItemId: episodeId, mediaItemType: 'podcastEpisode' as const, duration: 60, progress: 1, currentTime: 60, isFinished: true, hideFromContinueListening: false, ebookLocation: null, ebookProgress: null, lastUpdate: 0, startedAt: 0, finishedAt: 0 })
    signIn(makeUser('root', { mediaProgress: [finished('e3'), finished('e1')] }))
    localStorage.setItem('podcastEpisodesFilter', 'all')
    const podcast = makePodcast()
    const episodes = (podcast.media as { episodes: { id: string; publishedAt: number; title: string }[] }).episodes
    episodes.push({ ...episodes[1], id: 'e3', title: 'Episode e3', publishedAt: 3 })
    serveItem(podcast)
    const play = vi.fn()
    const off = bus.on('play-item', play)
    renderApp('/item/pi1')
    const user = userEvent.setup()

    // The cover's play button (each episode row also has one)
    await user.click((await screen.findAllByRole('button', { name: /^Play$/ }))[0])
    // Default sort is pub date descending: e3 (finished), e2, e1 (finished): start at e2, queue only e2
    expect(play.mock.calls[0][0]).toMatchObject({ libraryItemId: 'pi1', episodeId: 'e2' })
    expect(play.mock.calls[0][0].queueItems).toEqual([expect.objectContaining({ episodeId: 'e2', subtitle: 'Pod', duration: 60 })])
    off()
  })
})
