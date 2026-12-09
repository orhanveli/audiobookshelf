import { configure, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PodcastEpisodeDownload } from '@/api/types/misc'
import { makeLibrary, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule, sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

// The whole app renders (layout, lazy routes); a cold first render in a parallel run can take over the 1s default.
beforeAll(() => configure({ asyncUtilTimeout: 5000 }))
afterAll(() => configure({ asyncUtilTimeout: 1000 }))

const download = (id: string, extra: Partial<PodcastEpisodeDownload> = {}): PodcastEpisodeDownload => ({
  id,
  episodeDisplayTitle: `Download ${id}`,
  url: `https://cdn.example/${id}.mp3`,
  libraryItemId: 'li1',
  libraryId: 'lib1',
  isFinished: false,
  failed: false,
  startedAt: null,
  createdAt: 0,
  finishedAt: null,
  podcastTitle: 'The Show',
  podcastExplicit: false,
  season: null,
  episode: null,
  episodeType: 'full',
  publishedAt: null,
  ...extra
})

function setup(payload: { currentDownload?: PodcastEpisodeDownload; queue: PodcastEpisodeDownload[] }) {
  useAppHandlers([makeLibrary('lib1', { mediaType: 'podcast' })])
  let requests = 0
  server.use(http.get(apiPath('/api/libraries/lib1/episode-downloads'), () => (requests++, HttpResponse.json(payload))))
  signIn()
  const r = renderApp('/library/lib1/podcast/download-queue')
  return { ...r, requests: () => requests }
}

describe('podcast download queue page', () => {
  it('shows the empty state from GET /api/libraries/:id/episode-downloads', async () => {
    const { requests } = setup({ queue: [] })
    expect(await screen.findByText('No downloads currently in progress')).toBeInTheDocument()
    expect(requests()).toBe(1)
    expect(screen.queryByText('Download Queue')).not.toBeInTheDocument()
  })

  it('shows the current download and the queue table', async () => {
    setup({ currentDownload: download('d0', { season: '2', episode: '5' }), queue: [download('d1'), download('d2')] })
    expect(await screen.findByText('Download d0')).toBeInTheDocument()
    expect(screen.getByText('Download Queue')).toBeInTheDocument()
    expect(screen.getByText('Download d1')).toBeInTheDocument()
    expect(screen.getByText('Download d2')).toBeInTheDocument()
    expect(screen.getByText('2x')).toBeInTheDocument()
  })

  it('socket episode_download_queued / _started / _finished update the lists (this library only)', async () => {
    setup({ queue: [] })
    await screen.findByText('No downloads currently in progress')
    const socket = sockets.at(-1)!
    await waitFor(() => expect(socket.handlers.get('episode_download_queued')?.size).toBeGreaterThan(0))
    socket.trigger('episode_download_queued', download('d1'))
    socket.trigger('episode_download_queued', download('x1', { libraryId: 'other' }))
    expect(await screen.findByText('Download d1')).toBeInTheDocument()
    expect(screen.queryByText('Download x1')).not.toBeInTheDocument()
    socket.trigger('episode_download_started', download('d1'))
    await waitFor(() => expect(screen.queryByText('Download Queue')).not.toBeInTheDocument())
    expect(screen.getByText('Download d1')).toBeInTheDocument()
    expect(screen.queryByText('No downloads currently in progress')).not.toBeInTheDocument()
    socket.trigger('episode_download_finished', download('d1'))
    expect(await screen.findByText('No downloads currently in progress')).toBeInTheDocument()
  })
})
