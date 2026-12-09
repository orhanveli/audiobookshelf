import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import type { PodcastEpisodeDownload } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EpisodeFeed, getCleanEpisodeUrl } from './EpisodeFeed'
import { makeEpisode, makeFeedEpisode, makePodcastItem } from './test-fixtures'

const feed = [makeFeedEpisode('https://cdn.example/a.mp3?ts=1', { title: 'Alpha', publishedAt: 1000, guid: 'g-a' }), makeFeedEpisode('https://cdn.example/b.mp3?id=7&ts=2', { title: 'Beta', publishedAt: 3000 }), makeFeedEpisode('https://cdn.example/c.mp3', { title: 'Gamma', publishedAt: 2000 })]

function open(opts: { downloaded?: ReturnType<typeof makeEpisode>[]; queue?: Partial<PodcastEpisodeDownload>[] } = {}) {
  const onOpenChange = vi.fn()
  const r = renderWithProviders(<EpisodeFeed open onOpenChange={onOpenChange} libraryItem={makePodcastItem(opts.downloaded ?? [])} episodes={feed} downloadQueue={opts.queue ?? []} episodesDownloading={[]} />)
  return { ...r, onOpenChange }
}

const rowTitles = () => screen.getAllByTestId('feed-episode-title').map((e) => e.textContent)

describe('EpisodeFeed', () => {
  it('lists feed episodes newest first and toggles the sort', async () => {
    const { user } = open()
    await screen.findByRole('dialog', { name: 'The Show' })
    expect(rowTitles()).toEqual(['Beta', 'Gamma', 'Alpha'])
    await user.click(screen.getByRole('button', { name: /Sort Pub Date/ }))
    expect(rowTitles()).toEqual(['Alpha', 'Gamma', 'Beta'])
  })

  it('downloads the selected episodes: POST /api/podcasts/:id/download-episodes with the feed episodes and cleanUrl', async () => {
    let body: unknown = null
    server.use(http.post(apiPath('/api/podcasts/li1/download-episodes'), async ({ request }) => ((body = await request.json()), HttpResponse.text('OK'))))
    const success = vi.spyOn(toast, 'success')
    const { user, onOpenChange } = open()
    await screen.findByRole('dialog', { name: 'The Show' })
    expect(screen.getByRole('button', { name: 'No episodes selected' })).toBeDisabled()
    await user.click(screen.getByText('Beta'))
    expect(screen.getByRole('button', { name: 'Download episode' })).toBeEnabled()
    await user.click(screen.getByText('Alpha'))
    await user.click(screen.getByRole('button', { name: 'Download 2 episodes' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(success).toHaveBeenCalledWith('Started downloading episodes')
    expect(body).toEqual([
      { ...feed[1], cleanUrl: 'https://cdn.example/b.mp3?id=7&ts=2?id=7', isDownloading: false, isDownloaded: false },
      { ...feed[0], cleanUrl: 'https://cdn.example/a.mp3?ts=1', isDownloading: false, isDownloaded: false }
    ])
  })

  it('already-downloaded (by guid or clean url) and queued episodes cannot be selected', async () => {
    const downloaded = [makeEpisode('e1', { guid: 'g-a' }), makeEpisode('e2', { enclosure: { url: 'https://cdn.example/b.mp3?id=7&ts=2' } })]
    const { user } = open({ downloaded, queue: [{ id: 'd1', url: 'https://cdn.example/c.mp3' }] })
    await screen.findByRole('dialog', { name: 'The Show' })
    expect(screen.getAllByRole('checkbox')).toHaveLength(1) // only "select all"
    expect(screen.getAllByText('download_done')).toHaveLength(2)
    expect(screen.getByText('download')).toBeInTheDocument()
    await user.click(screen.getByText('Gamma'))
    expect(screen.getByRole('button', { name: 'No episodes selected' })).toBeDisabled()
  })

  it('getCleanEpisodeUrl is legacy: drops non-id params, but appends the kept id to the full URL', () => {
    expect(getCleanEpisodeUrl('https://x/a.mp3')).toBe('https://x/a.mp3')
    expect(getCleanEpisodeUrl('https://x/a.mp3?ts=1')).toBe('https://x/a.mp3?ts=1')
    expect(getCleanEpisodeUrl('https://x/a.mp3?id=7&ts=1')).toBe('https://x/a.mp3?id=7&ts=1?id=7')
  })

  it('says all downloaded when every feed episode is in the item', async () => {
    open({ downloaded: feed.map((f, i) => makeEpisode(`e${i}`, { enclosure: { url: f.enclosure.url } })) })
    expect(await screen.findByText('All episodes downloaded')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('select all picks every episode not downloaded; the search filters the list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { user } = open({ downloaded: [makeEpisode('e1', { guid: 'g-a' })] })
      await screen.findByRole('dialog', { name: 'The Show' })
      await user.click(screen.getByRole('checkbox', { name: 'Select all episodes' }))
      expect(screen.getByRole('button', { name: 'Download 2 episodes' })).toBeEnabled()
      await user.type(screen.getByPlaceholderText('Search episode..'), 'gam')
      vi.advanceTimersByTime(500)
      await waitFor(() => expect(rowTitles()).toEqual(['Gamma']))
      expect(screen.getByRole('checkbox', { name: 'Select 1 episodes showing' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
