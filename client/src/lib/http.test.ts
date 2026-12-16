import { delay } from 'msw/utils/delay'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { User } from '@/api/types/user'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { api, apiFetch, ApiError, configureHttp, refreshAccessToken } from './http'

const onAuthFailure = vi.fn()

function signIn(token: string) {
  useSession.getState().setAccessToken(token)
  useSession.getState().setUser({ id: 'u1', username: 'root' } as User)
}

beforeEach(() => {
  onAuthFailure.mockReset()
  configureHttp({ onAuthFailure })
})

describe('request shape', () => {
  test('relative paths get the base path and the bearer token', async () => {
    signIn('t1')
    let seen: { url: string; auth: string | null } | null = null
    server.use(
      http.get(apiPath('/api/libraries'), ({ request }) => {
        seen = { url: new URL(request.url).pathname, auth: request.headers.get('authorization') }
        return HttpResponse.json({ libraries: [] })
      })
    )
    await expect(api.get('/api/libraries')).resolves.toEqual({ libraries: [] })
    expect(seen).toEqual({ url: '/audiobookshelf/api/libraries', auth: 'Bearer t1' })
  })

  test('absolute URLs get neither the base path nor the token', async () => {
    signIn('t1')
    let auth: string | null = 'unset'
    server.use(
      http.get('https://api.github.com/x', ({ request }) => {
        auth = request.headers.get('authorization')
        return HttpResponse.json([])
      })
    )
    await apiFetch('https://api.github.com/x')
    expect(auth).toBeNull()
  })

  test('query drops undefined values', async () => {
    let search = ''
    server.use(
      http.get(apiPath('/api/q'), ({ request }) => {
        search = new URL(request.url).search
        return HttpResponse.json({})
      })
    )
    await api.get('/api/q', { query: { a: 1, b: undefined } })
    expect(search).toBe('?a=1')
  })

  test('object body is sent as JSON; FormData keeps its own content type', async () => {
    const types: (string | null)[] = []
    const bodies: unknown[] = []
    server.use(
      http.post(apiPath('/api/body'), async ({ request }) => {
        types.push(request.headers.get('content-type'))
        bodies.push(types.length === 1 ? await request.json() : null)
        return new HttpResponse(null, { status: 200 })
      })
    )
    await expect(api.post('/api/body', { a: 1 })).resolves.toBeNull()
    const form = new FormData()
    form.append('f', 'v')
    await api.post('/api/body', form)
    expect(types[0]).toBe('application/json')
    expect(bodies[0]).toEqual({ a: 1 })
    expect(types[1]).toMatch(/^multipart\/form-data; boundary=/)
  })

  test('non-JSON responses come back as text', async () => {
    server.use(http.get(apiPath('/api/text'), () => HttpResponse.text('hello')))
    await expect(api.get('/api/text')).resolves.toBe('hello')
  })

  test('timeoutMs rejects a slow request', async () => {
    server.use(
      http.get(apiPath('/api/slow'), async () => {
        await delay(500)
        return HttpResponse.json({})
      })
    )
    await expect(api.get('/api/slow', { timeoutMs: 10 })).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  test('500 with a JSON body rejects with ApiError and no refresh', async () => {
    signIn('t1')
    const refresh = vi.fn(() => HttpResponse.json({ user: { accessToken: 't2' } }))
    server.use(
      http.get(apiPath('/api/boom'), () => HttpResponse.json({ error: 'bad' }, { status: 500 })),
      http.post(apiPath('/auth/refresh'), refresh)
    )
    const err = await api.get('/api/boom').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 500, data: { error: 'bad' } })
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('401 and token refresh', () => {
  test('three concurrent 401s share one refresh and each retries once with the new token', async () => {
    signIn('t1')
    const refresh = vi.fn(async () => {
      await delay(20)
      return HttpResponse.json({ user: { accessToken: 't2' } })
    })
    const calls: Record<string, string[]> = { a: [], b: [], c: [] }
    const handler = (name: string) =>
      http.get(apiPath(`/api/${name}`), ({ request }) => {
        const auth = request.headers.get('authorization') ?? ''
        calls[name].push(auth)
        return auth === 'Bearer t2' ? HttpResponse.json({ name }) : new HttpResponse('Unauthorized', { status: 401 })
      })
    server.use(handler('a'), handler('b'), handler('c'), http.post(apiPath('/auth/refresh'), refresh))

    const results = await Promise.all([api.get('/api/a'), api.get('/api/b'), api.get('/api/c')])

    expect(results).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(calls).toEqual({ a: ['Bearer t1', 'Bearer t2'], b: ['Bearer t1', 'Bearer t2'], c: ['Bearer t1', 'Bearer t2'] })
    expect(localStorage.getItem('token')).toBe('t2')
    expect(useSession.getState().accessToken).toBe('t2')
    expect(onAuthFailure).not.toHaveBeenCalled()
  })

  test('a retried request that gets 401 again rejects without a second refresh', async () => {
    signIn('t1')
    const refresh = vi.fn(() => HttpResponse.json({ user: { accessToken: 't2' } }))
    server.use(
      http.get(apiPath('/api/always401'), () => new HttpResponse(null, { status: 401 })),
      http.post(apiPath('/auth/refresh'), refresh)
    )
    const err = await api.get('/api/always401').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(401)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test('refresh answering 401 rejects every waiter, clears the session and calls onAuthFailure once', async () => {
    signIn('t1')
    server.use(
      http.get(apiPath('/api/a'), () => new HttpResponse(null, { status: 401 })),
      http.get(apiPath('/api/b'), () => new HttpResponse(null, { status: 401 })),
      http.post(apiPath('/auth/refresh'), async () => {
        await delay(20)
        return new HttpResponse('Unauthorized', { status: 401 })
      })
    )
    const results = await Promise.allSettled([api.get('/api/a'), api.get('/api/b')])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(localStorage.getItem('token')).toBeNull()
    expect(useSession.getState().user).toBeNull()
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
  })

  test('a 401 that arrives after another request already refreshed retries with the current token and starts no refresh', async () => {
    signIn('t1')
    const refresh = vi.fn(() => HttpResponse.json({ user: { accessToken: 't2' } }))
    const seen: Record<string, string[]> = { slow: [], fast: [] }
    server.use(
      http.get(apiPath('/api/slow'), async ({ request }) => {
        const auth = request.headers.get('authorization') ?? ''
        seen.slow.push(auth)
        if (auth !== 'Bearer t1') return HttpResponse.json({ ok: 'slow' })
        await delay(80)
        return new HttpResponse(null, { status: 401 })
      }),
      http.get(apiPath('/api/fast'), ({ request }) => {
        const auth = request.headers.get('authorization') ?? ''
        seen.fast.push(auth)
        return auth === 'Bearer t2' ? HttpResponse.json({ ok: 'fast' }) : new HttpResponse(null, { status: 401 })
      }),
      http.post(apiPath('/auth/refresh'), refresh)
    )
    const results = await Promise.all([api.get('/api/slow'), api.get('/api/fast')])
    expect(results).toEqual([{ ok: 'slow' }, { ok: 'fast' }])
    expect(seen.slow).toEqual(['Bearer t1', 'Bearer t2'])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onAuthFailure).not.toHaveBeenCalled()
  })

  test('a 401 that arrives after a failed refresh rejects without another refresh or onAuthFailure', async () => {
    signIn('t1')
    const refresh = vi.fn(() => new HttpResponse('Unauthorized', { status: 401 }))
    server.use(
      http.get(apiPath('/api/slow'), async () => {
        await delay(80)
        return new HttpResponse(null, { status: 401 })
      }),
      http.get(apiPath('/api/fast'), () => new HttpResponse(null, { status: 401 })),
      http.post(apiPath('/auth/refresh'), refresh)
    )
    const results = await Promise.allSettled([api.get('/api/slow'), api.get('/api/fast')])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
  })

  test('a refresh answer without a token counts as a failure', async () => {
    signIn('t1')
    server.use(
      http.get(apiPath('/api/a'), () => new HttpResponse(null, { status: 401 })),
      http.post(apiPath('/auth/refresh'), () => HttpResponse.json({ user: {} }))
    )
    await expect(api.get('/api/a')).rejects.toThrow('No new access token received')
    expect(useSession.getState().user).toBeNull()
    expect(localStorage.getItem('token')).toBeNull()
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
  })

  test('a refresh that throws before its first await does not stay stuck', async () => {
    // A token that is not a valid header value makes `Headers.set` throw synchronously inside the refresh.
    useSession.getState().setAccessToken('bad\ntoken')
    await expect(refreshAccessToken()).rejects.toThrow()
    signIn('t1')
    server.use(http.post(apiPath('/auth/refresh'), () => HttpResponse.json({ user: { accessToken: 't2' } })))
    await expect(refreshAccessToken()).resolves.toBe('t2')
  })

  test('POST /login answering 401 clears the session and calls onAuthFailure without a refresh', async () => {
    signIn('t1')
    const refresh = vi.fn(() => HttpResponse.json({ user: { accessToken: 't2' } }))
    server.use(
      http.post(apiPath('/login'), () => new HttpResponse('Invalid', { status: 401 })),
      http.post(apiPath('/auth/refresh'), refresh)
    )
    const err = await api.post('/login', { username: 'a', password: 'b' }).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 401, data: 'Invalid' })
    expect(refresh).not.toHaveBeenCalled()
    expect(useSession.getState().user).toBeNull()
    expect(localStorage.getItem('token')).toBeNull()
    expect(onAuthFailure).toHaveBeenCalledTimes(1)
  })
})
