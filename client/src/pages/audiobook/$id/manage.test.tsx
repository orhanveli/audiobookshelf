import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { Task, TasksResponse } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { useTaskProgress } from '@/stores/task-progress'
import { SocketProvider } from '@/lib/socket'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { LocationProbe } from '@/test/bookshelf'
import { sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { ManageTools } from './manage'

vi.mock('socket.io-client', async () => (await import('@/test/fake-socket')).fakeSocketModule())

const file = (ino: string, index: number, filename: string, extra: object = {}) => ({ ino, index, metadata: { filename, size: 2048 }, duration: 60, codec: 'mp3', bitRate: 128000, channels: 2, channelLayout: 'stereo', exclude: false, ...extra })

const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  relPath: 'Author/Book',
  media: {
    metadata: { title: 'The Book' },
    chapters: [{ id: 0, start: 0, end: 60, title: 'Opening' }],
    audioFiles: [file('a', 1, 'one.mp3'), file('b', 2, 'two.mp3'), file('x', 3, 'excluded.mp3', { exclude: true })]
  }
}

const task = (action: string, extra: Partial<Task> = {}): Task => ({ id: `t-${action}`, action, data: { libraryItemId: 'li1' }, title: '', description: '', error: null, showSuccess: true, isFailed: false, isFinished: false, startedAt: 0, finishedAt: null, ...extra })

function setup(path = '/audiobook/li1/manage', tasks: TasksResponse = { tasks: [], queuedEmbedLIds: [] }) {
  queryClient.setQueryData(qk.item('li1', { expanded: 1 }), item)
  queryClient.setQueryData(qk.tasks(), tasks)
  const metadataObject = vi.fn(() => HttpResponse.json({ title: 'The Book', artist: 'An Author', year: null }))
  server.use(http.get(apiPath('/api/items/li1/metadata-object'), metadataObject))
  return {
    metadataObject,
    ...renderWithProviders(
      <>
        <ManageTools libraryItemId="li1" />
        <LocationProbe />
      </>,
      { path }
    )
  }
}

describe('audiobook manage tools', () => {
  test('embed tool by default: metadata preview from /metadata-object, chapters and the included audio files', async () => {
    const { metadataObject } = setup()
    expect(await screen.findByText('An Author')).toBeInTheDocument()
    expect(metadataObject).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Opening')).toBeInTheDocument()
    expect(screen.getByText('one.mp3')).toBeInTheDocument()
    expect(screen.queryByText('excluded.mp3')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start Metadata Embed' })).toBeInTheDocument()
  })

  test('embed asks first, then POSTs embed-metadata with backup=1 (unchecking backup sends 0 and is remembered)', async () => {
    const urls: string[] = []
    server.use(http.post(apiPath('/api/tools/item/li1/embed-metadata'), ({ request }) => (urls.push(new URL(request.url).search), HttpResponse.json({}))))
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Start Metadata Embed' }))
    expect(useUiStore.getState().confirm?.message).toBe('Are you sure you want to embed metadata in 2 audio files?')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(urls).toEqual(['?backup=1']))
  })

  test('backup off is saved to localStorage and sent as backup=0', async () => {
    const urls: string[] = []
    server.use(http.post(apiPath('/api/tools/item/li1/embed-metadata'), ({ request }) => (urls.push(new URL(request.url).search), HttpResponse.json({}))))
    const { user } = setup()
    await user.click(await screen.findByText('Backup Audio Files'))
    expect(localStorage.getItem('embedMetadataShouldBackup')).toBe('0')
    await user.click(screen.getByRole('button', { name: 'Start Metadata Embed' }))
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(urls).toEqual(['?backup=0']))
  })

  test('?tool=m4b selects the encoder; start POSTs encode-m4b with the card options as the query', async () => {
    const urls: string[] = []
    server.use(http.post(apiPath('/api/tools/item/li1/encode-m4b'), ({ request }) => (urls.push(new URL(request.url).search), HttpResponse.json({}))))
    const { user } = setup('/audiobook/li1/manage?tool=m4b')
    await user.click(await screen.findByRole('button', { name: 'Start M4B Encode' }))
    await waitFor(() => expect(urls).toEqual(['?codec=aac&bitrate=128k&channels=2']))
  })

  test('choosing a tool in the dropdown puts it in ?tool=', async () => {
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: /Embed Metadata/ }))
    await user.click(await screen.findByText('M4B Encoder'))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/audiobook/li1/manage?tool=m4b'))
    expect(screen.getByRole('button', { name: 'Start M4B Encode' })).toBeInTheDocument()
  })

  test('a running encode task shows its progress and per-file progress; cancel DELETEs encode-m4b', async () => {
    let deleted = false
    server.use(http.delete(apiPath('/api/tools/item/li1/encode-m4b'), () => ((deleted = true), HttpResponse.json({}))))
    const success = vi.spyOn(toast, 'success')
    useTaskProgress.setState({ taskProgress: { li1: '42%' }, audioFilesEncoding: { li1: { b: '17%' } }, audioFilesFinished: { li1: { a: true } } })
    const { user } = setup('/audiobook/li1/manage?tool=m4b', { tasks: [task('encode-m4b', { data: { libraryItemId: 'li1', encodeOptions: { bitrate: '64k', channels: '1', codec: 'opus' } } })], queuedEmbedLIds: [] })
    expect(await screen.findByText('42%')).toBeInTheDocument()
    expect(screen.getByText('17%')).toBeInTheDocument()
    expect(screen.getByText('check_circle')).toBeInTheDocument()
    expect(screen.getByLabelText('Audio Bitrate (e.g. 128k)')).toHaveValue('64k')
    await user.click(screen.getByRole('button', { name: 'Cancel Encode' }))
    await waitFor(() => expect(deleted).toBe(true))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Encode canceled'))
  })

  test('opened on the embed tool, a running encode task does not fill the read-only options (legacy init)', async () => {
    const { user } = setup('/audiobook/li1/manage', { tasks: [task('encode-m4b', { data: { libraryItemId: 'li1', encodeOptions: { bitrate: '64k', channels: '1', codec: 'opus' } } })], queuedEmbedLIds: [] })
    await user.click(await screen.findByRole('button', { name: /Embed Metadata/ }))
    await user.click(await screen.findByText('M4B Encoder'))
    expect(await screen.findByLabelText('Audio Bitrate (e.g. 128k)')).toHaveValue('128k')
    expect(screen.getByLabelText('Audio Codec')).toHaveValue('aac')
  })

  test('socket item_updated for this item fetches the metadata preview again; another item does not', async () => {
    signIn(makeUser('root'))
    queryClient.setQueryData(qk.item('li1', { expanded: 1 }), item)
    queryClient.setQueryData(qk.tasks(), { tasks: [], queuedEmbedLIds: [] })
    const metadataObject = vi.fn(() => HttpResponse.json({ title: 'The Book', artist: 'An Author', year: null }))
    server.use(http.get(apiPath('/api/items/li1/metadata-object'), metadataObject))
    renderWithProviders(
      <SocketProvider>
        <ManageTools libraryItemId="li1" />
      </SocketProvider>
    )
    expect(await screen.findByText('An Author')).toBeInTheDocument()
    const socket = sockets.at(-1)!
    socket.trigger('item_updated', { ...item, id: 'other' })
    socket.trigger('item_updated', item)
    await waitFor(() => expect(metadataObject).toHaveBeenCalledTimes(2))
  })

  test('a finished task shows the finished message; a failed one its error', async () => {
    setup('/audiobook/li1/manage?tool=m4b', { tasks: [task('encode-m4b', { isFinished: true, isFailed: true, error: 'ffmpeg died' })], queuedEmbedLIds: [] })
    expect(await screen.findByText('M4B Failed! ffmpeg died')).toBeInTheDocument()
  })

  test('a queued embed shows the queue alert', async () => {
    setup('/audiobook/li1/manage', { tasks: [], queuedEmbedLIds: ['li1', 'other'] })
    expect(await screen.findByText('Queued for metadata embed (2 in queue)')).toBeInTheDocument()
  })
})
