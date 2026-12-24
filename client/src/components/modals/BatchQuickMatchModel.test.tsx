import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { BatchQuickMatchModel } from './BatchQuickMatchModel'

describe('BatchQuickMatchModel', () => {
  test('posts the selected ids with the library provider and both overrides', async () => {
    setupLibrary({ library: { provider: 'audible.uk' } })
    server.use(
      http.get(apiPath('/api/search/providers'), () =>
        HttpResponse.json({
          providers: {
            books: [
              { value: 'google', text: 'Google Books' },
              { value: 'audible.uk', text: 'Audible.co.uk' }
            ],
            podcasts: []
          }
        })
      )
    )
    const posted = vi.fn()
    server.use(
      http.post(apiPath('/api/items/batch/quickmatch'), async ({ request }) => {
        posted(await request.json())
        return HttpResponse.json({})
      })
    )
    const info = vi.spyOn(toast, 'info')
    useUiStore.setState({
      selectedMediaItems: [
        { id: 'a', mediaType: 'book' },
        { id: 'b', mediaType: 'book' }
      ]
    })
    useUiStore.getState().openGlobalModal({ kind: 'batchQuickMatch' })
    const { user } = renderWithProviders(<BatchQuickMatchModel />)
    expect(await screen.findAllByText('2 items selected')).not.toHaveLength(0)
    expect(await screen.findByText('Audible.co.uk')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(posted).toHaveBeenCalledWith({ options: { provider: 'audible.uk', overrideDetails: true, overrideCover: true }, libraryItemIds: ['a', 'b'] }))
    await waitFor(() => expect(useUiStore.getState().modals.batchQuickMatch).toBeUndefined())
    expect(info).toHaveBeenCalled()
    expect(useUiStore.getState().processingBatch).toBe(false)
  })
})
