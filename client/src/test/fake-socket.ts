import { act } from '@testing-library/react'
import { vi } from 'vitest'

type Handler = (...args: unknown[]) => void

/** Stands in for a socket.io-client socket: records emits and lets a test trigger server events. */
export class FakeSocket {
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
}

/** Sockets created by the mocked `io()`, newest last. Use with `vi.mock('socket.io-client', () => fakeSocketModule())`. */
export const sockets: FakeSocket[] = []

export function fakeSocketModule() {
  return {
    io: vi.fn(() => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    })
  }
}
