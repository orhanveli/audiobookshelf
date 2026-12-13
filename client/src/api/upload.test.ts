import { http, HttpResponse } from 'msw/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/http'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { uploadWithProgress } from './upload'

// jsdom's XHR reports no upload progress, so a small fake stands in for the network.
class FakeXhr {
  static sent: FakeXhr[] = []
  static respond: (x: FakeXhr) => void = () => {}
  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: unknown
  status = 0
  responseText = ''
  responseHeaders: Record<string, string> = {}
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v
  }
  getResponseHeader(k: string) {
    return this.responseHeaders[k.toLowerCase()] ?? null
  }
  send(body: unknown) {
    this.body = body
    FakeXhr.sent.push(this)
    queueMicrotask(() => FakeXhr.respond(this))
  }
}

const reply = (x: FakeXhr, status: number, text = '', type = 'text/html') => {
  x.status = status
  x.responseText = text
  x.responseHeaders = { 'content-type': type }
  x.onload?.()
}

beforeEach(() => {
  FakeXhr.sent = []
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  useSession.setState({ accessToken: 'tok1' })
})
afterEach(() => vi.unstubAllGlobals())

describe('uploadWithProgress', () => {
  it('POSTs the form under the base path with the Authorization header and reports progress', async () => {
    FakeXhr.respond = (x) => {
      x.upload.onprogress?.({ lengthComputable: false, loaded: 1, total: 0 })
      x.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 200 })
      reply(x, 200, '{"ok":true}', 'application/json')
    }
    const form = new FormData()
    form.set('title', 'T')
    const progress = vi.fn()
    await expect(uploadWithProgress('/api/upload', form, progress)).resolves.toEqual({ ok: true })
    const [x] = FakeXhr.sent
    expect([x.method, x.url, x.headers.Authorization, x.body]).toEqual(['POST', apiPath('/api/upload'), 'Bearer tok1', form])
    expect(progress.mock.calls).toEqual([[50, 200]])
  })

  it('on 401 refreshes the token once and retries once with the new one', async () => {
    server.use(http.post(apiPath('/auth/refresh'), () => HttpResponse.json({ user: { accessToken: 'tok2' } })))
    FakeXhr.respond = (x) => (x.headers.Authorization === 'Bearer tok2' ? reply(x, 200, 'OK') : reply(x, 401, 'Unauthorized'))
    await expect(uploadWithProgress('/api/upload', new FormData(), () => {})).resolves.toBe('OK')
    expect(FakeXhr.sent.map((x) => x.headers.Authorization)).toEqual(['Bearer tok1', 'Bearer tok2'])
  })

  it('a failed upload rejects with an ApiError carrying the response text', async () => {
    FakeXhr.respond = (x) => reply(x, 500, 'Path already exists')
    const error = await uploadWithProgress('/api/upload', new FormData(), () => {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).data).toBe('Path already exists')
    expect(FakeXhr.sent).toHaveLength(1)
  })

  it('a network error rejects', async () => {
    FakeXhr.respond = (x) => x.onerror?.()
    await expect(uploadWithProgress('/api/upload', new FormData(), () => {})).rejects.toThrow('Network Error')
  })
})
