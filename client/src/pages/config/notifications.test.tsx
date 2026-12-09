import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SocketProvider } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './notifications'

vi.mock('socket.io-client', async () => (await import('@/test/fake-socket')).fakeSocketModule())

const notification = (id: string, extra: object = {}) => ({ id, libraryId: null, eventName: 'onPodcastEpisodeDownloaded', urls: ['apprise://secret-token'], titleTemplate: 'T', bodyTemplate: 'B', enabled: true, type: 'info', lastFiredAt: null, lastAttemptFailed: false, numConsecutiveFailedAttempts: 0, ...extra })
const settings = (notifications: object[]) => ({ id: 'notification-settings', appriseType: 'api', appriseApiUrl: 'http://apprise.test', notifications, maxFailedAttempts: 5, maxNotificationQueue: 20 })
const data = {
  events: [
    { name: 'onPodcastEpisodeDownloaded', requiresLibrary: true, description: 'Episode downloaded', variables: ['libraryItemId', 'episodeTitle'], defaults: { title: 'New Episode!', body: '{{episodeTitle}} downloaded' } },
    { name: 'onTest', requiresLibrary: false, description: 'Test event', variables: ['version'], defaults: { title: 'Test Title', body: 'Test Body' } }
  ]
}

function setup(list: object[] = [notification('n1')]) {
  server.use(http.get(apiPath('/api/notifications'), () => HttpResponse.json({ data, settings: settings(list) })))
  return renderWithProviders(
    <SocketProvider>
      <Page />
    </SocketProvider>,
    { session: { accessToken: 'tok', user: { id: 'me', type: 'root', permissions: {} } as never } }
  )
}

const card = async (eventName: string) => (await screen.findByText(eventName)).closest('div.rounded-xl') as HTMLElement

describe('config/notifications', () => {
  afterEach(() => vi.restoreAllMocks())

  it('loads settings into the form and lists notification cards', async () => {
    setup()
    expect(await screen.findByDisplayValue('http://apprise.test')).toBeInTheDocument()
    expect(screen.getByDisplayValue('20')).toBeInTheDocument()
    expect(screen.getByDisplayValue('5')).toBeInTheDocument()
    expect(within(await card('onPodcastEpisodeDownloaded')).getByText('apprise://secret-token')).toBeInTheDocument()
  })

  it('save: PATCH /api/notifications with the three settings; invalid URL and queue are rejected', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/notifications'), async ({ request }) => ((body = await request.json()), HttpResponse.json({}))))
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    const url = await screen.findByDisplayValue('http://apprise.test')
    await user.clear(url)
    await user.type(url, 'not a url')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(error).toHaveBeenCalledTimes(1)
    await user.clear(url)
    await user.type(url, 'http://new.test')
    const queue = screen.getByDisplayValue('20')
    await user.clear(queue)
    await user.type(queue, '0')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(error).toHaveBeenLastCalledWith('Max notification queue must be >= 0')
    await user.clear(queue)
    await user.type(queue, '7')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(body).toEqual({ appriseApiUrl: 'http://new.test', maxNotificationQueue: 7, maxFailedAttempts: 5 }))
  })

  it('disabled card: Enable sends PATCH /api/notifications/:id { id, enabled: true } and takes the returned settings', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/notifications/n1'), async ({ request }) => ((body = await request.json()), HttpResponse.json(settings([notification('n1')])))))
    const { user } = setup([notification('n1', { enabled: false })])
    await user.click(within(await card('onPodcastEpisodeDownloaded')).getByRole('button', { name: 'Enable' }))
    await waitFor(() => expect(body).toEqual({ id: 'n1', enabled: true }))
    expect(await within(await card('onPodcastEpisodeDownloaded')).findByRole('button', { name: 'Test' })).toBeInTheDocument()
  })

  it('test: confirm, then GET /api/notifications/:id/test; a failure toast says Failed: <server text>', async () => {
    server.use(http.get(apiPath('/api/notifications/n1/test'), () => HttpResponse.text('apprise down', { status: 500 })))
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    await user.click(within(await card('onPodcastEpisodeDownloaded')).getByRole('button', { name: 'Test' }))
    const confirm = useUiStore.getState().confirm
    expect(confirm).toMatchObject({ type: 'yesNo', message: 'Trigger this notification with test data?' })
    confirm?.callback(true)
    await waitFor(() => expect(error).toHaveBeenCalledWith('Failed: apprise down'))
  })

  it('onTest card: fire buttons call GET /api/notifications/test?fail=0 and ?fail=1', async () => {
    const fails: string[] = []
    server.use(http.get(apiPath('/api/notifications/test'), ({ request }) => (fails.push(new URL(request.url).searchParams.get('fail') ?? ''), HttpResponse.json({}))))
    const { user } = setup([notification('t1', { eventName: 'onTest' })])
    const c = await card('onTest')
    await user.click(within(c).getByRole('button', { name: 'Fire onTest event' }))
    await waitFor(() => expect(fails).toEqual(['0']))
    await user.click(within(c).getByRole('button', { name: 'Fire and Fail' }))
    await waitFor(() => expect(fails).toEqual(['0', '1']))
  })

  it('delete: confirm, DELETE /api/notifications/:id, list from the response', async () => {
    server.use(http.delete(apiPath('/api/notifications/n1'), () => HttpResponse.json(settings([]))))
    const { user } = setup()
    await user.click(within(await card('onPodcastEpisodeDownloaded')).getByRole('button', { name: 'delete' }))
    useUiStore.getState().confirm?.callback(true)
    expect(await screen.findByText('No Notifications')).toBeInTheDocument()
  })

  it('create: modal defaults to onTest templates, URL required, POST /api/notifications with the legacy payload, nothing logged', async () => {
    let body: unknown
    server.use(http.post(apiPath('/api/notifications'), async ({ request }) => ((body = await request.json()), HttpResponse.json(settings([notification('n1'), notification('n2', { eventName: 'onTest' })])))))
    const error = vi.spyOn(toast, 'error')
    const log = vi.spyOn(console, 'log')
    const { user } = setup()
    await card('onPodcastEpisodeDownloaded')
    await user.click(screen.getByRole('button', { name: /Create/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByDisplayValue('Test Title')).toBeInTheDocument()
    expect(within(dialog).getByText(/version/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Must enter an Apprise URL')
    // A typed URL not yet turned into a chip still counts (legacy `forceBlur`).
    await user.type(dialog.querySelector('input.abs-multi-select-input') as HTMLInputElement, 'json://new-secret')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ libraryId: null, eventName: 'onTest', urls: ['json://new-secret'], titleTemplate: 'Test Title', bodyTemplate: 'Test Body', enabled: true, type: null }))
    expect(await screen.findByText('onTest')).toBeInTheDocument()
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
  })

  it('edit: PATCH /api/notifications/:id with every editable field', async () => {
    let body: unknown
    server.use(http.patch(apiPath('/api/notifications/n1'), async ({ request }) => ((body = await request.json()), HttpResponse.json(settings([notification('n1', { titleTemplate: 'T2' })])))))
    const { user } = setup()
    await user.click(within(await card('onPodcastEpisodeDownloaded')).getByRole('button', { name: 'edit' }))
    const dialog = await screen.findByRole('dialog')
    const title = within(dialog).getByDisplayValue('T')
    await user.type(title, '2')
    await user.click(within(dialog).getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(body).toEqual({ id: 'n1', libraryId: null, eventName: 'onPodcastEpisodeDownloaded', urls: ['apprise://secret-token'], titleTemplate: 'T2', bodyTemplate: 'B', enabled: true, type: 'info' }))
  })

  it('socket notifications_updated replaces the settings', async () => {
    setup()
    await card('onPodcastEpisodeDownloaded')
    sockets.at(-1)?.trigger('notifications_updated', settings([notification('n9', { eventName: 'onBackupCompleted' })]))
    expect(await screen.findByText('onBackupCompleted')).toBeInTheDocument()
    expect(screen.queryByText('onPodcastEpisodeDownloaded')).not.toBeInTheDocument()
  })
})
