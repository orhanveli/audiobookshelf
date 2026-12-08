import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { io, type Socket } from 'socket.io-client'
import { routerBasePath } from '@/config'
import { usePresence } from '@/stores/presence'
import { session, useSession } from '@/stores/session'
import type { ClientToServerEvents, ServerToClientEvents } from './socket-events'

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>

interface SocketState {
  socket: AppSocket | null
  connected: boolean
  authenticated: boolean
}

const disconnected: SocketState = { socket: null, connected: false, authenticated: false }
const SocketContext = createContext<SocketState>(disconnected)
let activeSocket: AppSocket | null = null

/**
 * The app's one socket (legacy `layouts/default.vue`): mounted inside the authenticated layout, so `/login` and
 * `/share/*` never open one. Connects while the session has a token and authenticates on every connect.
 */
export function SocketProvider({ children }: { children: ReactNode }) {
  const hasToken = useSession((s) => !!s.accessToken)
  const token = useSession((s) => s.accessToken)
  const [state, setState] = useState<SocketState>(disconnected)
  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    if (!hasToken) return
    const socket: AppSocket = io(window.location.origin, { path: `${routerBasePath}/socket.io`, transports: ['websocket'], upgrade: false, reconnection: true })
    activeSocket = socket
    setState({ socket, connected: false, authenticated: false })

    const onConnect = () => {
      socket.emit('auth', session.getState().accessToken ?? '')
      setState((s) => ({ ...s, connected: true }))
    }
    const onDisconnect = () => setState((s) => ({ ...s, connected: false }))
    const onInit: ServerToClientEvents['init'] = (payload) => {
      if (payload?.usersOnline) usePresence.getState().setUsersOnline(payload.usersOnline)
      setState((s) => ({ ...s, authenticated: true }))
    }
    const onAuthFailed: ServerToClientEvents['auth_failed'] = (payload) => {
      console.error('[SOCKET] auth failed', payload?.message)
      setState((s) => ({ ...s, authenticated: false }))
    }
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('init', onInit)
    socket.on('auth_failed', onAuthFailed)

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('init', onInit)
      socket.off('auth_failed', onAuthFailed)
      socket.disconnect()
      if (activeSocket === socket) activeSocket = null
      setState(disconnected)
    }
  }, [hasToken])

  // Legacy `token_refreshed`: a socket that connected but failed auth (expired token) re-authenticates with the new token.
  useEffect(() => {
    const { socket, connected, authenticated } = stateRef.current
    if (socket && connected && !authenticated && token) socket.emit('auth', token)
  }, [token])

  return <SocketContext.Provider value={state}>{children}</SocketContext.Provider>
}

export function useSocket(): SocketState {
  return useContext(SocketContext)
}

/** Subscribes to a server event while mounted; always calls the latest `handler`. */
export function useSocketEvent<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]): void {
  const { socket } = useSocket()
  const handlerRef = useRef(handler)
  handlerRef.current = handler

  useEffect(() => {
    if (!socket) return
    const listener = ((...args: Parameters<ServerToClientEvents[E]>) => (handlerRef.current as (...a: Parameters<ServerToClientEvents[E]>) => void)(...args)) as ServerToClientEvents[E]
    // socket.io's typed on/off do not narrow a generic event name.
    const typed = socket as unknown as { on: (e: E, l: ServerToClientEvents[E]) => void; off: (e: E, l: ServerToClientEvents[E]) => void }
    typed.on(event, listener)
    return () => typed.off(event, listener)
  }, [socket, event])
}

/** Legacy `$root.socket.disconnect()` (logout). */
export function disconnectSocket(): void {
  activeSocket?.disconnect()
}
