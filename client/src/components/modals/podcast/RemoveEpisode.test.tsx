import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { RemoveEpisode } from './RemoveEpisode'
import { makeEpisode, makePodcastItem } from './test-fixtures'

function open(episodes = [makeEpisode('ep1')]) {
  const onOpenChange = vi.fn()
  const onClearSelected = vi.fn()
  const r = renderWithProviders(<RemoveEpisode open onOpenChange={onOpenChange} onClearSelected={onClearSelected} libraryItem={makePodcastItem(episodes)} episodes={episodes} />)
  return { ...r, onOpenChange, onClearSelected }
}

describe('RemoveEpisode', () => {
  it('removes one episode without ?hard: DELETE /api/podcasts/:id/episode/:episodeId', async () => {
    const urls: string[] = []
    server.use(http.delete(apiPath('/api/podcasts/li1/episode/:id'), ({ request }) => (urls.push(request.url), HttpResponse.json({}))))
    const { user, onOpenChange, onClearSelected } = open()
    expect(await screen.findByText('Are you sure you want to remove episode "Episode ep1"?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(onClearSelected).toHaveBeenCalled())
    expect(urls.map((u) => new URL(u).pathname + new URL(u).search)).toEqual([apiPath('/api/podcasts/li1/episode/ep1')])
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('hard delete adds ?hard=1 to every request and the button says Delete', async () => {
    const urls: string[] = []
    server.use(http.delete(apiPath('/api/podcasts/li1/episode/:id'), ({ request }) => (urls.push(new URL(request.url).pathname + new URL(request.url).search), HttpResponse.json({}))))
    const { user, onClearSelected } = open([makeEpisode('ep1'), makeEpisode('ep2')])
    expect(await screen.findByText('Are you sure you want to remove 2 episodes?')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Hard delete file' }))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onClearSelected).toHaveBeenCalled())
    expect(urls).toEqual([apiPath('/api/podcasts/li1/episode/ep1?hard=1'), apiPath('/api/podcasts/li1/episode/ep2?hard=1')])
  })

  it('stops at the first failure and toasts the server message', async () => {
    const error = vi.spyOn(toast, 'error')
    const urls: string[] = []
    server.use(http.delete(apiPath('/api/podcasts/li1/episode/:id'), ({ request }) => (urls.push(request.url), new HttpResponse('Nope', { status: 500 }))))
    const { user, onClearSelected, onOpenChange } = open([makeEpisode('ep1'), makeEpisode('ep2')])
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(onClearSelected).toHaveBeenCalled())
    expect(urls).toHaveLength(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(error).toHaveBeenCalledWith('Nope')
  })
})
