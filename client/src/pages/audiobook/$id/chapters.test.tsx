import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import { bus } from '@/lib/bus'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { installFakeMedia } from '@/test/fake-media'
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

async function setup(mediaPatch: Partial<typeof item.media> = {}) {
  queryClient.setQueryData(qk.item('li1', { expanded: 1 }), { ...item, media: { ...item.media, ...mediaPatch } })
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

  test('shift+click on a lock locks the whole range from the last lock clicked', async () => {
    const { user } = await setup({ chapters: [...item.media.chapters.slice(0, 1), { id: 1, start: 40, end: 70, title: 'Two' }, { id: 2, start: 70, end: 100, title: 'Three' }] })
    await user.click(screen.getAllByRole('button', { name: 'Lock chapter (Shift+click for range)' })[0])
    await user.keyboard('{Shift>}')
    await user.click(screen.getAllByRole('button', { name: 'Lock chapter (Shift+click for range)' })[1])
    await user.keyboard('{/Shift}')
    expect(screen.getAllByRole('button', { name: 'Unlock chapter (Shift+click for range)' })).toHaveLength(3)
  })

  test('lock all: a locked chapter cannot be removed and shift times refuses with every chapter locked', async () => {
    const warning = vi.spyOn(toast, 'warning')
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Lock all chapters' }))
    await user.click(screen.getAllByRole('button', { name: 'Remove chapter' })[1])
    expect(warning).toHaveBeenCalledWith('Chapter is locked.')
    expect(titles()).toEqual(['One', 'Two'])
    await user.click(screen.getByText('Show seconds'))
    await user.click(screen.getByRole('button', { name: 'Shift Times' }))
    await user.type(within(screen.getByTestId('shift-times')).getByRole('spinbutton'), '5')
    await user.click(within(screen.getByTestId('shift-times')).getByRole('button', { name: 'Add' }))
    expect(warning).toHaveBeenCalledWith('All chapters are locked. Unlock some chapters to shift their times.')
    await user.click(screen.getByRole('button', { name: 'Unlock all chapters' }))
    expect(screen.getAllByRole('button', { name: 'Lock chapter (Shift+click for range)' })).toHaveLength(2)
  })

  test('bulk input with a numbering pattern asks how many chapters, then adds them', async () => {
    const { user } = await setup()
    await user.type(screen.getByPlaceholderText("Enter chapter title or use numbering (e.g., 'Episode 1', 'Chapter 10', '1.')"), 'Chapter 1')
    await user.click(screen.getByRole('button', { name: 'Add chapter(s)' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Multiple Chapters' })
    const count = within(dialog).getByRole('spinbutton')
    await user.clear(count)
    await user.type(count, '3')
    await user.click(within(dialog).getByRole('button', { name: 'Add Chapters' }))
    expect(titles()).toEqual(['One', 'Two', 'Chapter 1', 'Chapter 2', 'Chapter 3'])
    expect(screen.queryByRole('dialog', { name: 'Add Multiple Chapters' })).not.toBeInTheDocument()
  })

  test('reset asks first, then restores the saved chapters', async () => {
    const { user } = await setup()
    await user.click(screen.getAllByRole('button', { name: 'Insert chapter below' })[0])
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to reset chapters and undo the changes you made?')
    act(() => useUiStore.getState().confirm?.callback(true))
    expect(titles()).toEqual(['One', 'Two'])
  })

  describe('chapter preview (P4-R27)', () => {
    const session = { id: 'ps1', playMethod: 0, audioTracks: item.media.tracks }

    function previewServer(opts: { playResponse?: Promise<unknown> } = {}) {
      const calls = { play: [] as unknown[], close: [] as string[], sync: 0 }
      server.use(
        http.post(apiPath('/api/items/li1/play'), async ({ request }) => {
          calls.play.push(await request.json())
          if (opts.playResponse) await opts.playResponse
          return HttpResponse.json(session)
        }),
        http.post(apiPath('/api/session/:id/close'), async ({ request, params }) => (calls.close.push(`${params.id}:${await request.text()}`), new HttpResponse(null, { status: 200 }))),
        http.post(apiPath('/api/session/:id/sync'), () => (calls.sync++, new HttpResponse(null, { status: 200 })))
      )
      return calls
    }
    const audio = () => document.getElementById('chapter-audio') as HTMLAudioElement | null
    const fire = (type: string) => act(() => void audio()!.dispatchEvent(new Event(type)))

    test('plays the chapter in its own <audio> from a direct-play preview session, then stops and closes it without a body', async () => {
      const media = installFakeMedia()
      localStorage.setItem('absDeviceId', 'main-device')
      const calls = previewServer()
      const busEvents: string[] = []
      const offs = (['play-item', 'pause-item'] as const).map((e) => bus.on(e, () => busEvents.push(e)))
      const playerBefore = usePlayerStore.getState()
      const { user } = await setup()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[1])
      await waitFor(() => expect(audio()?.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/2')))
      const deviceId = localStorage.getItem('absPreviewDeviceId')
      expect(deviceId).toBeTruthy()
      expect(calls.play).toEqual([{ deviceInfo: { clientName: 'Abs Web', deviceId }, supportedMimeTypes: [], mediaPlayer: 'html5', forceTranscode: false, forceDirectPlay: true }])
      expect(deviceId).not.toBe('main-device')
      fire('loadeddata')
      expect(media.play).toHaveBeenCalledTimes(1)
      expect(audio()!.currentTime).toBe(0)
      expect(await screen.findByRole('button', { name: 'Pause chapter playback' })).toBeInTheDocument()
      expect(screen.getByText('0s')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Pause chapter playback' }))
      expect(audio()).toBeNull()
      await waitFor(() => expect(calls.close).toEqual(['ps1:']))
      expect(calls.sync).toBe(0)
      expect(busEvents).toEqual([])
      expect(usePlayerStore.getState()).toBe(playerBefore)
      offs.forEach((off) => off())
    })

    test('clicking the elapsed time moves the chapter start by it and ends the preview', async () => {
      installFakeMedia()
      const calls = previewServer()
      const success = vi.spyOn(toast, 'success')
      const { user } = await setup()
      await user.click(screen.getByText('Show seconds'))
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[1])
      await waitFor(() => expect(audio()).not.toBeNull())
      const start = Date.now()
      fire('loadeddata')
      vi.spyOn(Date, 'now').mockReturnValue(start + 3500)
      await user.click(await screen.findByText('3s'))
      expect(success).toHaveBeenCalledWith('Chapter start time adjusted by 3 seconds')
      expect(screen.getAllByTestId('chapter-start').map((el) => (el.querySelector('input') as HTMLInputElement).value)).toEqual(['0', '43'])
      expect(audio()).toBeNull()
      await waitFor(() => expect(calls.close).toEqual(['ps1:']))
      expect(calls.sync).toBe(0)
    })

    test('ended plays the next track from its start; the last track ending closes the preview', async () => {
      installFakeMedia()
      const calls = previewServer()
      const { user } = await setup()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[0])
      await waitFor(() => expect(audio()?.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/1')))
      fire('loadeddata')
      fire('ended')
      expect(audio()!.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/2'))
      fire('loadeddata')
      expect(audio()!.currentTime).toBe(0)
      fire('ended')
      expect(audio()).toBeNull()
      await waitFor(() => expect(calls.close).toEqual(['ps1:']))
      expect(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })).toHaveLength(2)
    })

    test('a preview stopped while loading never plays when its audio loads late (P4-R29)', async () => {
      const media = installFakeMedia()
      const calls = previewServer()
      const { user } = await setup()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[0])
      await waitFor(() => expect(audio()).not.toBeNull())
      const stale = audio()!
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[1])
      await waitFor(() => expect(audio()?.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/2')))
      expect(audio()).not.toBe(stale)
      act(() => void stale.dispatchEvent(new Event('loadeddata')))
      act(() => void stale.dispatchEvent(new Event('play')))
      act(() => void stale.dispatchEvent(new Event('ended')))
      expect(media.play).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: 'Pause chapter playback' })).toBeNull()
      expect(audio()!.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/2'))
      expect(calls.close).toEqual(['ps1:'])
    })

    test('a stopped preview drops its src and reloads, so the browser stops downloading the track', async () => {
      const media = installFakeMedia()
      previewServer()
      const { user } = await setup()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[0])
      await waitFor(() => expect(audio()?.getAttribute('src')).toBe(apiPath('/public/session/ps1/track/1')))
      const stale = audio()!
      media.load.mockClear()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[1])
      await waitFor(() => expect(audio()).not.toBe(stale))
      expect(stale.hasAttribute('src')).toBe(false)
      expect(media.load.mock.contexts).toContain(stale)
    })

    test('leaving the page closes the preview, also a session that arrives after leaving', async () => {
      installFakeMedia()
      let release!: () => void
      const calls = previewServer({ playResponse: new Promise<void>((r) => (release = r)) })
      const { user, unmount } = await setup()
      await user.click(screen.getAllByRole('button', { name: 'Listen to beginning of chapter' })[0])
      await waitFor(() => expect(calls.play).toHaveLength(1))
      unmount()
      release()
      await waitFor(() => expect(calls.close).toEqual(['ps1:']))
      expect(audio()).toBeNull()
      expect(calls.sync).toBe(0)
    })
  })
})
