import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import { toast } from '@/lib/toast'
import { LocationProbe } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { TrackOrder } from './edit'

const file = (ino: string, index: number, filename: string, extra: object = {}) => ({ ino, index, metadata: { filename, size: 1024 }, duration: 60, trackNumFromFilename: null, trackNumFromMeta: null, discNumFromFilename: null, discNumFromMeta: null, exclude: false, ...extra })

const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  isFile: false,
  media: {
    metadata: { title: 'Book' },
    audioFiles: [file('a', 1, 'b-second.mp3', { trackNumFromFilename: 2, trackNumFromMeta: 1 }), file('b', 2, 'a-first.mp3', { trackNumFromFilename: 1, trackNumFromMeta: 2 }), file('c', 3, 'c-third.mp3', { trackNumFromFilename: 3, trackNumFromMeta: 3 })]
  }
}

async function renderPage() {
  queryClient.setQueryData(qk.item('li1', { expanded: 1 }), item)
  const result = renderWithProviders(
    <>
      <TrackOrder libraryItemId="li1" />
      <LocationProbe />
    </>
  )
  await screen.findAllByTestId('track-row')
  return result
}

const filenames = () => screen.getAllByTestId('track-filename').map((el) => el.textContent?.trim())

// dnd-kit measures rows to find the next drop target; jsdom has no layout, so stack the rows 40px apart.
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const row = this.closest('.item')
    const i = row?.parentElement ? Array.prototype.indexOf.call(row.parentElement.children, row) : 0
    return { x: 0, y: i * 40, top: i * 40, left: 0, bottom: i * 40 + 40, right: 800, width: 800, height: 40, toJSON: () => ({}) } as DOMRect
  })
})
afterEach(() => vi.useRealTimers())

describe('audiobook track order (edit)', () => {
  test('sorts by file name, by track number from file name and back to the current order', async () => {
    const { user } = await renderPage()
    expect(filenames()).toEqual(['b-second.mp3', 'a-first.mp3', 'c-third.mp3'])
    await user.click(screen.getByText('Filename'))
    expect(filenames()).toEqual(['a-first.mp3', 'b-second.mp3', 'c-third.mp3'])
    await user.click(screen.getByText('Track from Metadata'))
    expect(filenames()).toEqual(['b-second.mp3', 'a-first.mp3', 'c-third.mp3'])
    await user.click(screen.getByText('Track from Filename'))
    expect(filenames()).toEqual(['a-first.mp3', 'b-second.mp3', 'c-third.mp3'])
    await user.click(screen.getByText('Current'))
    expect(filenames()).toEqual(['b-second.mp3', 'a-first.mp3', 'c-third.mp3'])
  })

  test('a row moves down with the keyboard (dnd-kit keyboard sensor)', async () => {
    const { user } = await renderPage()
    const first = screen.getAllByTestId('track-row')[0]
    first.focus()
    await user.keyboard(' ')
    await user.keyboard('{ArrowDown}')
    await user.keyboard(' ')
    await waitFor(() => expect(filenames()).toEqual(['a-first.mp3', 'b-second.mp3', 'c-third.mp3']))
  })

  test('excluding a file moves it to the top with new index -1; it cannot be dragged', async () => {
    const { user } = await renderPage()
    const row = screen.getAllByTestId('track-row')[2]
    await user.click(within(row).getByRole('switch'))
    expect(filenames()).toEqual(['c-third.mp3', 'b-second.mp3', 'a-first.mp3'])
    const rows = screen.getAllByTestId('track-row')
    expect(rows[0]).toHaveClass('exclude')
    expect(rows[0]).toHaveAttribute('aria-disabled', 'true')
    expect(rows.map((r) => r.firstElementChild?.textContent?.trim())).toEqual(['-1', '1', '2'])
    // Included again: it goes right after the excluded files (none now), i.e. to the top.
    await user.click(within(rows[0]).getByRole('switch'))
    expect(screen.getAllByTestId('track-row').map((r) => r.firstElementChild?.textContent?.trim())).toEqual(['1', '2', '3'])
  })

  test('save sends the edit.vue body to PATCH /api/items/:id/tracks and goes to the item page', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/items/li1/tracks'), async ({ request }) => ((body = await request.json()), HttpResponse.json({}))))
    const success = vi.spyOn(toast, 'success')
    const { user } = await renderPage()
    await user.click(within(screen.getAllByTestId('track-row')[1]).getByRole('switch'))
    await user.click(screen.getByRole('button', { name: 'Save Tracklist' }))
    await waitFor(() =>
      expect(body).toEqual({
        orderedFileData: [
          { index: 2, filename: 'a-first.mp3', ino: 'b', exclude: true },
          { index: 1, filename: 'b-second.mp3', ino: 'a', exclude: false },
          { index: 3, filename: 'c-third.mp3', ino: 'c', exclude: false }
        ]
      })
    )
    await waitFor(() => expect(success).toHaveBeenCalledWith('Tracks Updated'))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/item/li1'))
  })
})
