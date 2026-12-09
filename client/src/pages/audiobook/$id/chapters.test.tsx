import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import { bus } from '@/lib/bus'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { ChaptersEditor } from './chapters'

const audioFile = (ino: string, index: number, filename: string, duration: number) => ({ ino, index, metadata: { filename, size: 1 }, duration, exclude: false })

const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  media: {
    duration: 100,
    coverPath: null,
    metadata: { title: 'The Book', asin: 'B0ASIN', authors: [{ id: 'a1', name: 'An Author' }] },
    chapters: [
      { id: 0, start: 0, end: 40, title: 'One' },
      { id: 1, start: 40, end: 100, title: 'Two' }
    ],
    audioFiles: [audioFile('a', 1, 'Part 1.mp3', 40), audioFile('b', 2, 'Part 2.mp3', 60)],
    tracks: [
      { index: 1, startOffset: 0, duration: 40, title: 'Part 1.mp3', contentUrl: '/api/items/li1/file/a', mimeType: 'audio/mpeg' },
      { index: 2, startOffset: 40, duration: 60, title: 'Part 2.mp3', contentUrl: '/api/items/li1/file/b', mimeType: 'audio/mpeg' }
    ]
  }
}

const lookup = {
  brandIntroDurationMs: 2000,
  brandOutroDurationMs: 0,
  runtimeLengthMs: 100000,
  runtimeLengthSec: 100,
  chapters: [
    { title: 'L1', startOffsetMs: 0, startOffsetSec: 0, lengthMs: 50000 },
    { title: 'L2', startOffsetMs: 50000, startOffsetSec: 50, lengthMs: 50000 }
  ]
}

async function setup() {
  queryClient.setQueryData(qk.item('li1', { expanded: 1 }), item)
  const result = renderWithProviders(<ChaptersEditor libraryItemId="li1" />)
  await screen.findByDisplayValue('One')
  return result
}

const titles = () => screen.getAllByTestId('chapter-title').map((el) => (el.querySelector('input') as HTMLInputElement).value)

describe('audiobook chapters', () => {
  test('shows the saved chapters; Save and Reset appear only after a change', async () => {
    const { user } = await setup()
    expect(titles()).toEqual(['One', 'Two'])
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    await user.clear(screen.getByDisplayValue('Two'))
    await user.type(screen.getAllByTestId('chapter-title')[1].querySelector('input') as HTMLInputElement, ' Second ')
    await user.tab()
    expect(titles()).toEqual(['One', 'Second'])
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })

  test('insert below adds an untitled chapter at the same start (flagged), remove takes it out again', async () => {
    const { user } = await setup()
    await user.click(screen.getAllByRole('button', { name: 'Insert chapter below' })[0])
    expect(titles()).toEqual(['One', '', 'Two'])
    expect(screen.getAllByText('error_outline')).toHaveLength(1)
    await user.click(screen.getAllByRole('button', { name: 'Remove chapter' })[1])
    expect(titles()).toEqual(['One', 'Two'])
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  test('set chapters from tracks: one chapter per track named after the file', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Set chapters from tracks' }))
    expect(titles()).toEqual(['Part 1', 'Part 2'])
  })

  test('shift times moves every chapter but the first', async () => {
    const { user } = await setup()
    await user.click(screen.getByText('Show seconds'))
    await user.click(screen.getByRole('button', { name: 'Shift Times' }))
    const shift = within(screen.getByTestId('shift-times')).getByRole('spinbutton')
    await user.clear(shift)
    await user.type(shift, '5')
    await user.click(within(screen.getByTestId('shift-times')).getByRole('button', { name: 'Add' }))
    expect(screen.getAllByTestId('chapter-start').map((el) => (el.querySelector('input') as HTMLInputElement).value)).toEqual(['0', '45'])
  })

  test('a start before the previous one is flagged and blocks save with the legacy message', async () => {
    const error = vi.spyOn(toast, 'error')
    const post = vi.fn(() => HttpResponse.json({ updated: true }))
    server.use(http.post(apiPath('/api/items/li1/chapters'), post))
    const { user } = await setup()
    await user.click(screen.getByText('Show seconds'))
    const second = screen.getAllByTestId('chapter-start')[1].querySelector('input') as HTMLInputElement
    await user.clear(second)
    await user.type(second, '0')
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(error).toHaveBeenCalledWith('Chapters have errors')
    expect(post).not.toHaveBeenCalled()
  })

  test('save POSTs the chapters with renumbered ids and ends set to the next start, then reloads the item', async () => {
    let body: unknown
    const success = vi.spyOn(toast, 'success')
    const reload = vi.fn(() => HttpResponse.json({ ...item, media: { ...item.media, chapters: [item.media.chapters[0], { id: 1, start: 40, end: 100, title: 'Second' }] } }))
    server.use(
      http.post(apiPath('/api/items/li1/chapters'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ updated: true }))),
      http.get(apiPath('/api/items/li1'), reload)
    )
    const { user } = await setup()
    await user.click(screen.getAllByRole('button', { name: 'Insert chapter below' })[1])
    await user.type(screen.getAllByTestId('chapter-title')[2].querySelector('input') as HTMLInputElement, 'Extra')
    await user.tab()
    await user.click(screen.getAllByRole('button', { name: 'Remove chapter' })[2])
    await user.clear(screen.getByDisplayValue('Two'))
    await user.type(screen.getAllByTestId('chapter-title')[1].querySelector('input') as HTMLInputElement, 'Second')
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(body).toEqual({
        chapters: [
          { id: 0, start: 0, end: 40, title: 'One', error: null },
          { id: 1, start: 40, end: 100, title: 'Second', error: null }
        ]
      })
    )
    await waitFor(() => expect(success).toHaveBeenCalledWith('Chapters updated'))
    await waitFor(() => expect(reload).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument())
  })

  test('remove all asks first, then POSTs an empty list', async () => {
    let body: unknown
    server.use(
      http.post(apiPath('/api/items/li1/chapters'), async ({ request }) => ((body = await request.json()), HttpResponse.json({ updated: false }))),
      http.get(apiPath('/api/items/li1'), () => HttpResponse.json(item))
    )
    const info = vi.spyOn(toast, 'info')
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Remove All' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to remove all chapters?')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(body).toEqual({ chapters: [] }))
    await waitFor(() => expect(info).toHaveBeenCalledWith('No updates were necessary'))
  })

  test('lookup: GET /api/search/chapters with the ASIN and stored region, then apply with the branding offset removed', async () => {
    localStorage.setItem('audibleRegion', 'UK')
    const searches: string[] = []
    server.use(http.get(apiPath('/api/search/chapters'), ({ request }) => (searches.push(new URL(request.url).search), HttpResponse.json(lookup))))
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Lookup' }))
    expect(await screen.findByRole('dialog', { name: 'Find Chapters' })).toBeInTheDocument()
    expect(screen.getByLabelText('ASIN')).toHaveValue('B0ASIN')
    await user.click(screen.getByText('Remove Audible intro and outro from chapters'))
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(searches).toEqual(['?asin=B0ASIN&region=UK']))
    await user.click(await screen.findByRole('button', { name: 'Apply Chapters' }))
    expect(titles()).toEqual(['L1', 'L2'])
    await user.click(screen.getByText('Show seconds'))
    expect(screen.getAllByTestId('chapter-start').map((el) => (el.querySelector('input') as HTMLInputElement).value)).toEqual(['0', '48'])
  })

  test('lookup: the ASIN is sent encoded; an error answer shows its string and the ASIN hint', async () => {
    const searches: string[] = []
    server.use(http.get(apiPath('/api/search/chapters'), ({ request }) => (searches.push(new URL(request.url).search), HttpResponse.json({ error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' }))))
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Lookup' }))
    const asin = await screen.findByLabelText('ASIN')
    await user.clear(asin)
    await user.type(asin, 'B0&x=1')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(searches).toEqual(['?asin=B0%26x%3D1&region=US']))
    expect(await screen.findByText('Invalid ASIN')).toBeInTheDocument()
    expect(screen.getByText('Ensure you are using the ASIN from the correct Audible region, not Amazon.')).toBeInTheDocument()
  })

  test('play chapter emits play-item at the chapter start', async () => {
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user } = await setup()
    await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[1])
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ libraryItemId: 'li1', episodeId: null, startTime: 40 }))
    off()
  })
})
