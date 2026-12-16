import { describe, expect, jest, test } from 'bun:test'
import type { AppDeps } from '../../src/deps'
import type { PortContext } from '../../src/ports/context'
import { CoverSearch } from '../../src/realtime/cover-search'
import { useTempDir } from '../auth/helpers'
import { nextEvent, record, roundTrip, startSockets, useSocketCleanup } from './socket-helpers'

useTempDir()
useSocketCleanup()

type Search = (libraryItem: unknown, provider: string, title: string, author: string) => Promise<unknown[]>

/** Fake A7 finders; `providers` stands in for `BookFinder.providers`. */
function finders(search: Search, findCovers: (term: string) => Promise<string[] | null> = async () => [], providers = ['google', 'audible']) {
  const bookFinder = { providers, search: jest.fn(search) }
  const podcastFinder = { findCovers: jest.fn(findCovers) }
  const overrideDeps = (deps: AppDeps) => ({ ...deps, areas: { ...deps.areas, metadata: { ...deps.areas.metadata, bookFinder, podcastFinder } } }) as unknown as AppDeps
  return { bookFinder, podcastFinder, overrideDeps }
}

const byProvider: Record<string, unknown[]> = {
  google: [{ cover: 'g1' }, { cover: 'g1' }, { covers: ['g2', 'g3'], cover: 'g4' }, 'g5'],
  audible: [{ title: 'no cover' }]
}

describe('search_covers over sockets', () => {
  test('from an unauthed socket: cover_search_error Unauthorized', async () => {
    const s = await startSockets()
    const socket = await s.connected()
    const error = nextEvent(socket, 'cover_search_error')
    socket.emit('search_covers', { requestId: 'r1', title: 'T' })
    expect(await error).toEqual({ requestId: 'r1', error: 'Unauthorized' })
  })

  test('without title or requestId: cover_search_error Invalid request parameters', async () => {
    const s = await startSockets()
    const { socket } = await s.authed('user')
    const seen = record(socket)
    socket.emit('search_covers', { requestId: 'r1' })
    socket.emit('search_covers', { title: 'T' })
    socket.emit('search_covers', 'not an object')
    await roundTrip(socket)
    expect(seen).toEqual([
      ['cover_search_error', { requestId: 'r1', error: 'Invalid request parameters' }],
      ['cover_search_error', { error: 'Invalid request parameters' }],
      ['cover_search_error', { error: 'Invalid request parameters' }]
    ])
  })

  test('a book search over two providers: one result per provider with covers (de-duplicated), then complete', async () => {
    const f = finders(async (_item, provider) => byProvider[provider]!)
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    const seen = record(socket)
    const complete = nextEvent(socket, 'cover_search_complete')
    socket.emit('search_covers', { requestId: 'r1', title: 'Dune', author: 'Herbert', provider: 'all' })
    expect(await complete).toEqual({ requestId: 'r1' })
    expect(seen).toEqual([
      ['cover_search_result', { requestId: 'r1', provider: 'google', covers: ['g1', 'g2', 'g3', 'g4', 'g5'], total: 5 }],
      ['cover_search_complete', { requestId: 'r1' }]
    ])
    expect(f.bookFinder.search.mock.calls).toEqual([
      [null, 'google', 'Dune', 'Herbert'],
      [null, 'audible', 'Dune', 'Herbert']
    ])
  })

  test('provider "best" searches google, fantlab and audible; one provider name searches only it; no author is ""', async () => {
    const f = finders(async () => [])
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    for (const [requestId, provider] of [['r1', 'best'], ['r2', 'openlibrary']]) {
      const complete = nextEvent(socket, 'cover_search_complete')
      socket.emit('search_covers', { requestId, title: 'T', provider })
      await complete
    }
    expect(f.bookFinder.search.mock.calls.map((c) => [c[1], c[3]])).toEqual([
      ['google', ''],
      ['fantlab', ''],
      ['audible', ''],
      ['openlibrary', '']
    ])
  })

  test('a provider that throws: cover_search_provider_error, the others still report', async () => {
    const f = finders(async (_item, provider) => {
      if (provider === 'audible') throw new Error('boom')
      return byProvider.google!
    })
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    const seen = record(socket)
    const complete = nextEvent(socket, 'cover_search_complete')
    socket.emit('search_covers', { requestId: 'r1', title: 'T', provider: 'all' })
    await complete
    expect(seen.map(([e]) => e).sort()).toEqual(['cover_search_complete', 'cover_search_provider_error', 'cover_search_result'])
    expect(seen.find(([e]) => e === 'cover_search_provider_error')).toEqual(['cover_search_provider_error', { requestId: 'r1', provider: 'audible', error: 'boom' }])
  })

  test('cancel_cover_search of a running search: cover_search_cancelled and no later result; of an unknown id nothing', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const f = finders(async () => {
      await gate
      return [{ cover: 'late' }]
    })
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    const seen = record(socket)
    socket.emit('search_covers', { requestId: 'r1', title: 'T', provider: 'google' })
    await roundTrip(socket)
    socket.emit('cancel_cover_search', 'r1')
    socket.emit('cancel_cover_search', 'unknown')
    await roundTrip(socket)
    release()
    await Bun.sleep(20)
    await roundTrip(socket)
    expect(seen).toEqual([['cover_search_cancelled', { requestId: 'r1' }]])
  })

  test('cancel_cover_search from an unauthed socket does nothing', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const f = finders(async () => {
      await gate
      return [{ cover: 'c' }]
    })
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    const unauthed = await s.connected()
    const seenUnauthed = record(unauthed)
    const complete = nextEvent(socket, 'cover_search_complete')
    socket.emit('search_covers', { requestId: 'r1', title: 'T', provider: 'google' })
    await roundTrip(socket)
    unauthed.emit('cancel_cover_search', 'r1')
    await roundTrip(unauthed)
    release()
    expect(await complete).toEqual({ requestId: 'r1' })
    expect(seenUnauthed).toEqual([])
  })

  test('podcast: true uses podcastFinder.findCovers(title) only, reported as itunes', async () => {
    const f = finders(async () => [{ cover: 'book' }], async () => ['p1', 'p1', 'p2'])
    const s = await startSockets({ overrideDeps: f.overrideDeps })
    const { socket } = await s.authed('user')
    const seen = record(socket)
    const complete = nextEvent(socket, 'cover_search_complete')
    socket.emit('search_covers', { requestId: 'r1', title: 'Pod', author: 'A', provider: 'all', podcast: true })
    await complete
    expect(seen).toEqual([
      ['cover_search_result', { requestId: 'r1', provider: 'itunes', covers: ['p1', 'p2'], total: 2 }],
      ['cover_search_complete', { requestId: 'r1' }]
    ])
    expect(f.podcastFinder.findCovers.mock.calls).toEqual([['Pod']])
    expect(f.bookFinder.search).not.toHaveBeenCalled()
  })
})

describe('CoverSearch', () => {
  const ctxWith = (f: ReturnType<typeof finders>) => ({ deps: () => f.overrideDeps({ areas: { metadata: {} } } as unknown as AppDeps) }) as unknown as PortContext

  test('a provider slower than 10 s times out as a provider error (TimeoutError), the search still completes', async () => {
    jest.useFakeTimers()
    try {
      const f = finders((_item, provider) => (provider === 'google' ? new Promise(() => {}) : Promise.resolve([{ cover: 'a' }])))
      const search = new CoverSearch(ctxWith(f))
      const events: unknown[] = []
      const done = search.startSearch(
        'r1',
        { title: 'T', provider: 'all' },
        (r) => events.push(['result', r]),
        () => events.push(['complete']),
        (provider, message) => events.push(['error', provider, message])
      )
      await Promise.resolve()
      jest.advanceTimersByTime(9_999)
      await Promise.resolve()
      expect(events).toEqual([['result', { provider: 'audible', covers: ['a'], total: 1 }]])
      jest.advanceTimersByTime(1)
      await done
      expect(events).toEqual([['result', { provider: 'audible', covers: ['a'], total: 1 }], ['error', 'google', 'Provider timeout'], ['complete']])
    } finally {
      jest.useRealTimers()
    }
  })

  test('abortAll ends every running search at once: no result, no complete, no error, timers cleared', async () => {
    const f = finders(() => new Promise(() => {}), () => new Promise(() => {}))
    const search = new CoverSearch(ctxWith(f))
    const events: unknown[] = []
    const record = (name: string) => (...args: unknown[]) => events.push([name, ...args])
    const searches = [
      search.startSearch('r1', { title: 'T', provider: 'all' }, record('result'), record('complete'), record('error')),
      search.startSearch('r2', { title: 'T', podcast: true }, record('result'), record('complete'), record('error'))
    ]
    await Promise.resolve()
    search.abortAll()
    const timeout = Bun.sleep(1000).then(() => 'hung')
    // resolving well before the 10 s provider timeout shows the abort, not a timer, ended them
    expect(await Promise.race([Promise.all(searches).then(() => 'done'), timeout])).toBe('done')
    expect(events).toEqual([])
    expect(search.cancelSearch('r1')).toBe(false)
    expect(search.cancelSearch('r2')).toBe(false)
  })

  test('the same requestId twice runs once; cancelSearch answers whether a search was running', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const f = finders(async () => {
      await gate
      return []
    })
    const search = new CoverSearch(ctxWith(f))
    const noop = () => {}
    const first = search.startSearch('r1', { title: 'T', provider: 'google' }, noop, noop, noop)
    await search.startSearch('r1', { title: 'T', provider: 'google' }, noop, noop, noop)
    expect(f.bookFinder.search).toHaveBeenCalledTimes(1)
    expect(search.cancelSearch('r1')).toBe(true)
    expect(search.cancelSearch('r1')).toBe(false)
    release()
    await first
  })
})
