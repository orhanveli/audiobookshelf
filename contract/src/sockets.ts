import { io, type Socket } from 'socket.io-client'
import { diffParsed, replaceRoots } from './compare'
import { capture, placeholderFiller, runSetup, type Tokens } from './run'
import { rootPlaceholders, type ServerHandle } from './servers'
import type { ContractRequest, Diff, SocketCase } from './types'

/** Per client, the events it received (as `record` keeps them) in arrival order, roots and origin normalised. */
export type SocketTranscript = Record<string, { event: string; args: unknown[] }[]>

/** Transcript entry for a `waitFor` (or a connect) that timed out on the new server: `args` are the event and the timeout. */
const NOT_RECEIVED = '<not received>'
const DEFAULT_WAIT_MS = 5000
const escapePointer = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1')

/**
 * Run one socket case against one server: its `setup`, then its steps, then `settleMs` for trailing events. Then every client
 * is disconnected and the harness waits `settleMs` again, so no socket (or its disconnect handling) leaks into the next case.
 */
export async function runSocketCase(server: ServerHandle, tokens: Tokens, c: SocketCase, stubOrigin?: string, strict = server.name === 'legacy'): Promise<SocketTranscript> {
  const setupBodies = await runSetup(server, tokens, c.name, c.setup ?? [], stubOrigin)
  const filler = (name: string) => placeholderFiller(tokens, spec(name).as, c.name, stubOrigin, server.mediaDir, setupBodies)
  const roots = rootPlaceholders(server)
  const base = new URL(server.baseUrl)
  const transcript: SocketTranscript = Object.fromEntries(Object.keys(c.clients).map((name) => [name, []]))
  // Every event per client, recorded or not, and how many of each name earlier `waitFor` steps consumed.
  const received: Record<string, string[]> = Object.fromEntries(Object.keys(c.clients).map((name) => [name, []]))
  const consumed: Record<string, Record<string, number>> = Object.fromEntries(Object.keys(c.clients).map((name) => [name, {}]))
  const listeners = new Set<() => void>()
  const sockets = new Map<string, Socket>()
  let frozen = false

  const spec = (name: string) => {
    const s = c.clients[name]
    if (!s) throw new Error(`${c.name}: no client "${name}" in clients`)
    return s
  }
  const socketOf = (name: string) => {
    const socket = sockets.get(name)
    if (!socket) throw new Error(`${c.name}: client ${name} is used before its connect step`)
    return socket
  }
  /** `strict` (legacy): a missing event means the case is wrong. On the new server it is recorded, and compared as a diff. */
  const missed = (name: string, event: string, ms: number) => {
    if (strict) throw new Error(`${c.name}: ${server.name}: client ${name} got no "${event}" within ${ms} ms`)
    transcript[name]!.push({ event: NOT_RECEIVED, args: [event, ms] })
  }

  const connect = async (name: string) => {
    const s = spec(name)
    const socket = io(base.origin, {
      path: `${s.mount === 'root' ? '' : base.pathname}/socket.io`,
      ...(s.transport ? { transports: [s.transport] } : {}),
      forceNew: true,
      reconnection: false,
      timeout: DEFAULT_WAIT_MS
    })
    sockets.set(name, socket)
    socket.onAny((event: string, ...args: unknown[]) => {
      if (frozen) return
      received[name]!.push(event)
      if (!c.record?.[name] || c.record[name].includes(event)) transcript[name]!.push({ event, args: JSON.parse(replaceRoots(JSON.stringify(args), roots)) })
      for (const f of listeners) f()
    })
    const connected = await new Promise<boolean>((resolve) => {
      socket.once('connect', () => resolve(true))
      socket.once('connect_error', () => resolve(false))
    })
    if (!connected) return missed(name, 'connect', DEFAULT_WAIT_MS)
    if (s.as !== 'anon') socket.emit('auth', filler(name).fill(s.authToken ?? '{{accessToken}}'))
  }

  /** Resolves true once `event` arrived one more time than earlier waits on this client consumed. */
  const waitFor = (name: string, event: string, ms: number) => {
    spec(name)
    const need = (consumed[name]![event] = (consumed[name]![event] ?? 0) + 1)
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        listeners.delete(check)
        clearTimeout(timer)
        resolve(ok)
      }
      const check = () => received[name]!.filter((e) => e === event).length >= need && done(true)
      const timer = setTimeout(() => done(false), ms)
      listeners.add(check)
      check()
    })
  }

  try {
    for (const step of c.steps) {
      if ('connect' in step) await connect(step.connect)
      else if ('emit' in step) socketOf(step.client).emit(step.emit, ...(filler(step.client).fillJson(step.args ?? []) as unknown[]))
      else if ('waitFor' in step) {
        const ms = step.timeoutMs ?? DEFAULT_WAIT_MS
        if (!(await waitFor(step.client, step.waitFor, ms))) missed(step.client, step.waitFor, ms)
      } else if ('http' in step) await capture(server, tokens, { ...step.http, name: c.name } as ContractRequest, stubOrigin, setupBodies)
      else if ('disconnect' in step) socketOf(step.disconnect).disconnect()
      else await Bun.sleep(step.sleep)
    }
    await Bun.sleep(c.settleMs ?? 300)
    frozen = true
  } finally {
    for (const socket of sockets.values()) socket.disconnect()
    await Bun.sleep(c.settleMs ?? 300)
  }
  return transcript
}

/** Per client: a `waitFor` the new server never answered, else the first difference after `allow` (pointers `/<client>/<i>/args/...`). */
export function compareTranscripts(legacy: SocketTranscript, next: SocketTranscript, c: SocketCase): Diff[] {
  const diffs: Diff[] = []
  for (const name of new Set([...Object.keys(legacy), ...Object.keys(next)])) {
    const timedOut = next[name]?.find((e) => e.event === NOT_RECEIVED)
    if (timedOut) {
      const [event, ms] = timedOut.args
      diffs.push({ kind: 'socket', path: `/${escapePointer(name)}`, legacy: `"${event}" received`, next: `no "${event}" within ${ms} ms` })
      continue
    }
    const d = diffParsed({ [name]: legacy[name] ?? [] }, { [name]: next[name] ?? [] }, c.allow ?? [])
    if (d) diffs.push({ kind: 'socket', ...d })
  }
  return diffs
}
