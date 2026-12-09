import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SocketProvider } from '@/lib/socket'
import { sockets } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './log'

vi.mock('socket.io-client', async () => (await import('@/test/fake-socket')).fakeSocketModule())

const entry = (message: string, level: number) => ({ timestamp: '2026-01-01 10:00:00.000', source: 'x', message, levelName: ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR'][level], level })

function setup() {
  server.use(
    http.get(apiPath('/api/logger-data'), () => HttpResponse.json({ currentDailyLogs: [entry('debug line', 1), entry('Info Line', 2), entry('warn line', 3)] })),
    http.patch(apiPath('/api/settings'), async ({ request }) => HttpResponse.json({ success: true, serverSettings: { logLevel: ((await request.json()) as { logLevel: number }).logLevel } }))
  )
  return renderWithProviders(
    <SocketProvider>
      <Page />
    </SocketProvider>,
    { session: { accessToken: 'tok', user: { id: 'me', type: 'root', permissions: {} } as never, serverSettings: { logLevel: 2 } as never } }
  )
}

describe('config/log', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('loads logger data, shows entries at or above the server log level, and listens for log events', async () => {
    const { unmount } = setup()
    expect(await screen.findByText('Info Line')).toBeInTheDocument()
    expect(screen.getByText('warn line')).toBeInTheDocument()
    expect(screen.queryByText('debug line')).not.toBeInTheDocument()
    const socket = sockets.at(-1)!
    await waitFor(() => expect(socket.emit).toHaveBeenCalledWith('set_log_listener', 2))
    socket.trigger('log', entry('live line', 3))
    expect(await screen.findByText('live line')).toBeInTheDocument()
    unmount()
    expect(socket.emit).toHaveBeenCalledWith('remove_log_listener')
  })

  it('level change saves logLevel and re-emits set_log_listener', async () => {
    const { user } = setup()
    await screen.findByText('Info Line')
    const socket = sockets.at(-1)!
    await user.click(screen.getByRole('button', { name: /Server Log Level/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Debug' }))
    await waitFor(() => expect(socket.emit).toHaveBeenLastCalledWith('set_log_listener', 1))
    expect(await screen.findByText('debug line')).toBeInTheDocument()
  })

  it('search filters messages case-insensitively after 500 ms', async () => {
    const { user } = setup()
    await screen.findByText('Info Line')
    await user.type(screen.getByPlaceholderText('Search..'), 'INFO')
    expect(screen.getByText('warn line')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('warn line')).not.toBeInTheDocument(), { timeout: 2000 })
    expect(screen.getByText('Info Line')).toBeInTheDocument()
  })

  it('no entries shows the empty message', async () => {
    server.use(http.get(apiPath('/api/logger-data'), () => HttpResponse.json({ currentDailyLogs: [] })))
    renderWithProviders(<Page />, { session: { serverSettings: { logLevel: 2 } as never } })
    expect(await screen.findByText('No Logs')).toBeInTheDocument()
  })
})
