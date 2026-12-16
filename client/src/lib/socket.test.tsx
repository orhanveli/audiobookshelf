import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { OnlineUser } from '@/api/types/user'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'

type Handler = (...args: unknown[]) => void

class FakeSocket {
  handlers = new Map<string, Set<Handler>>()
  emit = vi.fn()
  disconnect = vi.fn()
  io = { on: vi.fn(), off: vi.fn() }
  on(event: string, handler: Handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set())
    this.handlers.get(event)?.add(handler)
    return this
  }
  off(event: string, handler: Handler) {
    this.handlers.get(event)?.delete(handler)
    return this
  }
  trigger(event: string, ...args: unknown[]) {
    act(() => this.handlers.get(event)?.forEach((h) => h(...args)))
  }
  listenerCount(event: string) {
    return this.handlers.get(event)?.size ?? 0
  }
}

const sockets: FakeSocket[] = []
vi.mock('socket.io-client', () => ({
  io: vi.fn(() => {
    const socket = new FakeSocket()
    sockets.push(socket)
    return socket
  })
}))

const { io } = await import('socket.io-client')
const { SocketProvider, useSocket, useSocketEvent } = await import('./socket')

function Status() {
  const { connected, authenticated } = useSocket()
  return <p>{`connected=${connected} authenticated=${authenticated}`}</p>
}

function renderProvider(children = <Status />) {
  return render(<SocketProvider>{children}</SocketProvider>)
}

beforeEach(() => {
  sockets.length = 0
  vi.mocked(io).mockClear()
})

describe('SocketProvider', () => {
  test('does not connect without a token', () => {
    renderProvider()
    expect(io).not.toHaveBeenCalled()
  })

  test('connects under the base path with websocket-only transport and authenticates on connect', () => {
    useSession.getState().setAccessToken('t1')
    renderProvider()

    expect(io).toHaveBeenCalledTimes(1)
    expect(vi.mocked(io).mock.calls[0]).toEqual([window.location.origin, { path: '/audiobookshelf/socket.io', transports: ['websocket'], upgrade: false, reconnection: true }])
    const socket = sockets[0]

    socket.trigger('connect')
    expect(socket.emit).toHaveBeenCalledWith('auth', 't1')
    expect(screen.getByText('connected=true authenticated=false')).toBeInTheDocument()

    const usersOnline = [{ id: 'u1', username: 'root' }] as OnlineUser[]
    socket.trigger('init', { userId: 'u1', username: 'root', usersOnline })
    expect(screen.getByText('connected=true authenticated=true')).toBeInTheDocument()
    expect(usePresence.getState().usersOnline).toEqual(usersOnline)

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    socket.trigger('auth_failed', { message: 'Invalid token' })
    expect(consoleError).toHaveBeenCalledWith('[SOCKET] auth failed', 'Invalid token')
    expect(screen.getByText('connected=true authenticated=false')).toBeInTheDocument()
  })

  test('re-sends auth when the token changes while connected but not authenticated, not once authenticated', () => {
    useSession.getState().setAccessToken('t1')
    renderProvider()
    const socket = sockets[0]
    socket.trigger('connect')
    socket.emit.mockClear()

    act(() => useSession.getState().setAccessToken('t2'))
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith('auth', 't2')

    socket.trigger('init', {})
    socket.emit.mockClear()
    act(() => useSession.getState().setAccessToken('t3'))
    expect(socket.emit).not.toHaveBeenCalled()
    expect(io).toHaveBeenCalledTimes(1)
  })

  test('session.clear() disconnects', () => {
    useSession.getState().setAccessToken('t1')
    renderProvider()
    act(() => useSession.getState().clear())
    expect(sockets[0].disconnect).toHaveBeenCalled()
    expect(screen.getByText('connected=false authenticated=false')).toBeInTheDocument()
  })

  test('unmount disconnects', () => {
    useSession.getState().setAccessToken('t1')
    const { unmount } = renderProvider()
    unmount()
    expect(sockets[0].disconnect).toHaveBeenCalled()
  })
})

describe('useSocketEvent', () => {
  function Listener({ onUpdate }: { onUpdate: (id: string) => void }) {
    useSocketEvent('item_updated', (item) => onUpdate(item.id))
    return null
  }

  test('uses the latest handler and unsubscribes on unmount', () => {
    useSession.getState().setAccessToken('t1')
    const first = vi.fn()
    const second = vi.fn()
    const { rerender, unmount } = renderProvider(<Listener onUpdate={first} />)
    const socket = sockets[0]
    expect(socket.listenerCount('item_updated')).toBe(1)

    rerender(
      <SocketProvider>
        <Listener onUpdate={second} />
      </SocketProvider>
    )
    socket.trigger('item_updated', { id: 'li1' })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith('li1')
    expect(socket.listenerCount('item_updated')).toBe(1)

    unmount()
    expect(socket.listenerCount('item_updated')).toBe(0)
  })
})
