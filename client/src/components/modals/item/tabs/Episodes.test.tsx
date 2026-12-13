import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import type { PodcastEpisode } from '@/api/types/library-item'
import { toast } from '@/lib/toast'
import { fakeSocketModule } from '@/test/fake-socket'
import { makePodcast, recordRequests, setupEditModal } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

function serveCheckNew(count: number) {
  const gets: string[] = []
  server.use(
    http.get(apiPath('/api/podcasts/:id/checknew'), ({ request, params }) => {
      gets.push(`${params.id as string}${new URL(request.url).search}`)
      return HttpResponse.json({ episodes: Array.from({ length: count }, (_, i) => ({ id: `e${i}` })) })
    })
  )
  return gets
}

describe('Episodes tab', () => {
  it('lists the episodes', async () => {
    const episodes = [{ id: 'ep1', episode: '7', title: 'Pilot', duration: 3725, size: 2048 }] as PodcastEpisode[]
    setupEditModal({ item: makePodcast('pod1', { episodes }), tab: 'episodes' })
    expect(await screen.findByText('Pilot')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('1:02:05')).toBeInTheDocument()
  })

  it('PATCHes only { lastEpisodeCheck } when the date changed, then checks with the limit', async () => {
    const calls = recordRequests()
    const gets = serveCheckNew(2)
    const success = vi.spyOn(toast, 'success')
    const { user } = setupEditModal({ item: makePodcast(), tab: 'episodes' })
    const date = await screen.findByLabelText('Look for new episodes after this date')
    expect(date).toHaveValue('2026-01-02T03:04')
    fireEvent.change(date, { target: { value: '2026-02-03T04:05' } })
    await user.click(screen.getByRole('button', { name: 'Check & Download New Episodes' }))
    await waitFor(() => expect(gets).toEqual(['pod1?limit=3']))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/items/pod1/media', body: { lastEpisodeCheck: new Date(2026, 1, 3, 4, 5).valueOf() } })
    await waitFor(() => expect(success).toHaveBeenCalledWith('2 new episodes found'))
  })

  it('checks without a PATCH when the date is unchanged', async () => {
    const calls = recordRequests()
    const gets = serveCheckNew(0)
    const info = vi.spyOn(toast, 'info')
    const { user } = setupEditModal({ item: makePodcast(), tab: 'episodes' })
    await user.click(await screen.findByRole('button', { name: 'Check & Download New Episodes' }))
    await waitFor(() => expect(gets).toHaveLength(1))
    expect(calls).toEqual([])
    await waitFor(() => expect(info).toHaveBeenCalledWith('No new episodes found'))
  })
})
