import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { fakeSocketModule } from '@/test/fake-socket'
import { makePodcast, recordRequests, setupEditModal } from '@/test/item-edit-fixtures'

vi.mock('socket.io-client', () => fakeSocketModule())

describe('Schedule tab', () => {
  it('enabling auto-download sends the Schedule.vue body (unchanged counts left out)', async () => {
    const calls = recordRequests()
    const { user } = setupEditModal({ item: makePodcast(), tab: 'schedule' })
    const noChanges = await screen.findByRole('button', { name: 'No updates were necessary' })
    expect(noChanges).toBeDisabled()
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/items/pod1/media', body: { autoDownloadEpisodes: true, autoDownloadSchedule: '0 * * * *' } })
  })

  it('disabling sends only autoDownloadEpisodes and changed counts', async () => {
    const calls = recordRequests()
    const { user } = setupEditModal({ item: makePodcast('pod1', { autoDownloadEpisodes: true }), tab: 'schedule' })
    await screen.findByRole('button', { name: 'No updates were necessary' })
    await user.click(screen.getAllByRole('checkbox')[0])
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({ autoDownloadEpisodes: false })
  })

  it('without a feed URL shows only the warning', async () => {
    const item = makePodcast()
    item.media.metadata.feedUrl = null
    setupEditModal({ item, tab: 'schedule' })
    expect(await screen.findByText('Podcast does not have an RSS feed')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})
