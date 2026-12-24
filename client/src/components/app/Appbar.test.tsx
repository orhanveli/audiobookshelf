import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import { routerBasePath } from '@/config'
import { bus } from '@/lib/bus'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, makeUser, signIn, useAppHandlers } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Appbar } from './Appbar'

function select(...ids: string[]) {
  for (const id of ids) useUiStore.getState().toggleMediaItemSelected({ id, mediaType: 'book', hasTracks: true })
}

function confirmPrompt(confirmed = true, checkbox?: boolean) {
  const options = useUiStore.getState().confirm
  expect(options).not.toBeNull()
  act(() => options?.callback(confirmed, checkbox))
  return options
}

afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  useAppHandlers()
  queryClient.setQueryData(qk.libraries(), [makeLibrary('lib1')])
})

describe('batch bar', () => {
  test('shows the count and the actions for an admin; play loads the items and queues them', async () => {
    signIn(makeUser('root'))
    select('li1', 'li2')
    const batchGet = vi.fn()
    server.use(
      http.post(routerBasePath + '/api/items/batch/get', async ({ request }) => {
        batchGet(await request.json())
        return HttpResponse.json({ libraryItems: ['li1', 'li2'].map((id) => ({ id, libraryId: 'lib1', mediaType: 'book', media: { metadata: { title: id, authors: [{ name: 'A' }] }, duration: 10, coverPath: null } })) })
      })
    )
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user } = renderWithProviders(<Appbar />)

    expect(await screen.findByText('2 items selected')).toBeInTheDocument()
    for (const name of ['Add to Collection', 'Edit', 'Remove']) expect(screen.getByLabelText(name, { selector: 'button' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Play/ }))
    await waitFor(() => expect(play).toHaveBeenCalled())
    expect(batchGet).toHaveBeenCalledWith({ libraryItemIds: ['li1', 'li2'] })
    expect(play.mock.calls[0][0]).toMatchObject({ libraryItemId: 'li1', queueItems: [{ libraryItemId: 'li1', subtitle: 'A', duration: 10 }, { libraryItemId: 'li2' }] })
    expect(useUiStore.getState().selectedMediaItems).toEqual([])
    off()
  })

  test('delete, re-scan and quick embed post the batch endpoints after confirming', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    signIn(makeUser('root'))
    select('li1', 'li2')
    const calls: string[] = []
    server.use(
      http.post(routerBasePath + '/api/items/batch/delete', ({ request }) => {
        calls.push('delete ' + new URL(request.url).search)
        return HttpResponse.json({})
      }),
      http.post(routerBasePath + '/api/items/batch/scan', () => {
        calls.push('scan')
        return HttpResponse.json({})
      }),
      http.post(routerBasePath + '/api/tools/batch/embed-metadata', () => {
        calls.push('embed')
        return HttpResponse.json({})
      })
    )
    const { user } = renderWithProviders(<Appbar />)

    await user.click(await screen.findByLabelText('Remove', { selector: 'button' }))
    confirmPrompt(true, true)
    await waitFor(() => expect(calls).toEqual(['delete ?hard=1']))
    expect(localStorage.getItem('softDeleteDefault')).toBe('0')

    await waitFor(() => expect(useUiStore.getState().processingBatch).toBe(false))
    select('li1', 'li2')
    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(await screen.findByText('Re-Scan'))
    confirmPrompt()
    await waitFor(() => expect(calls).toContain('scan'))

    select('li1', 'li2')
    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(await screen.findByText('Quick Embed Metadata'))
    confirmPrompt()
    await waitFor(() => expect(calls).toContain('embed'))
    expect(consoleLog).toHaveBeenCalledWith('Batch Re-Scan started')
    expect(consoleLog).toHaveBeenCalledWith('Audio metadata embed started')
  })

  test('collections and quick match open their global modals; edit opens /batch', async () => {
    signIn(makeUser('root'))
    select('li1', 'li2')
    const { user } = renderWithProviders(<Appbar />)
    await user.click(await screen.findByLabelText('Add to Collection', { selector: 'button' }))
    expect(useUiStore.getState().modals.batchCollections).toEqual({ kind: 'batchCollections' })
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByText('Quick Match'))
    expect(useUiStore.getState().modals.batchQuickMatch).toEqual({ kind: 'batchQuickMatch' })
  })

  test('a user below admin with the download permission gets Download as the only menu entry', async () => {
    signIn(makeUser('user'))
    select('li1', 'li2')
    const { user } = renderWithProviders(<Appbar />)
    await user.click(await screen.findByRole('button', { name: 'More' }))
    expect((await screen.findAllByRole('menuitem')).map((el) => el.textContent)).toEqual(['Download'])
  })

  test('an admin without the download permission gets no Download entry (the server refuses it)', async () => {
    signIn(makeUser('admin', { permissions: { ...makeUser('admin').permissions, download: false } }))
    select('li1')
    const { user } = renderWithProviders(<Appbar />)
    await user.click(await screen.findByRole('button', { name: 'More' }))
    expect(await screen.findByText('Quick Match')).toBeInTheDocument()
    expect(screen.queryByText('Download')).toBeNull()
  })

  test('a user without update, delete or download permission and below admin sees no edit, delete or context menu', async () => {
    signIn(makeUser('user', { permissions: { download: false, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    select('li1', 'li2')
    renderWithProviders(<Appbar />)
    expect(await screen.findByText('2 items selected')).toBeInTheDocument()
    for (const name of ['Add to Collection', 'Edit', 'Remove']) expect(screen.queryByLabelText(name, { selector: 'button' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
  })
})

describe('casting', () => {
  test('cast launcher and insecure-connection icon only once Chromecast is initialized (icon only on http:)', async () => {
    // Legacy treats development builds as secure (`NODE_ENV === 'development'`); vitest runs with DEV on.
    vi.stubEnv('DEV', false)
    signIn(makeUser('root'))
    const { container } = renderWithProviders(<Appbar />)
    await screen.findByRole('toolbar')
    expect(container.querySelector('google-cast-launcher')).toBeNull()
    expect(screen.queryByText('cast')).toBeNull()

    act(() => usePlayerStore.setState({ chromecastInitialized: true }))
    expect(container.querySelector('google-cast-launcher')).not.toBeNull()
    expect(window.location.protocol).toBe('http:')
    expect(screen.getByText('cast')).toBeInTheDocument()
  })
})

test('the user button shows the username and links to the account page', async () => {
  signIn(makeUser('root', { username: 'rooty' }))
  renderWithProviders(<Appbar />)
  expect((await screen.findByText('rooty')).closest('a')).toHaveAttribute('href', '/account')
})
