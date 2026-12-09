import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { BadBodyError, parseBody } from '../../src/http/body'

const MB = 1024 * 1024

// `parseBody` on a real Hono request, so `c.req.raw.body` is the stream a server would hand over.
async function parse(init: RequestInit): Promise<{ body?: Record<string, unknown>; error?: BadBodyError }> {
  const app = new Hono()
  let result: { body?: Record<string, unknown>; error?: BadBodyError } = {}
  app.post('/', async (c) => {
    result = await parseBody(c).then((body) => ({ body }), (error) => ({ error }))
    return c.text('')
  })
  await app.request('/', { method: 'POST', ...init, duplex: 'half' } as RequestInit)
  return result
}

/** A body of `chunkSize` chunks that never ends; `pulled` counts the chunks the consumer asked for. */
function endless(chunkSize: number) {
  const state = { pulled: 0, cancelled: false }
  const chunk = new Uint8Array(chunkSize).fill(0x20) // spaces: valid JSON whitespace
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled++
      controller.enqueue(chunk)
    },
    cancel() {
      state.cancelled = true
    }
  })
  return { state, body }
}

describe('parseBody size limit', () => {
  test('a chunked JSON body over 10 MB is a 413 and the stream is cancelled soon after the limit', async () => {
    const { state, body } = endless(MB)
    const { error } = await parse({ body, headers: { 'content-type': 'application/json' } })
    expect(error).toBeInstanceOf(BadBodyError)
    expect(error?.status).toBe(413)
    expect(state.cancelled).toBe(true)
    expect(state.pulled).toBeLessThan(10 + 6) // limit (10) plus the stream's own read-ahead, nowhere near "all of it"
  })

  test('a chunked urlencoded body over 5 MB is a 413', async () => {
    const { state, body } = endless(MB)
    const { error } = await parse({ body, headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(error?.status).toBe(413)
    expect(state.pulled).toBeLessThan(5 + 6)
  })

  test('a declared Content-Length over the limit is a 413 without reading the body', async () => {
    const { state, body } = endless(1024)
    const { error } = await parse({ body, headers: { 'content-type': 'application/json', 'content-length': String(11 * MB) } })
    expect(error?.status).toBe(413)
    expect(state.pulled).toBeLessThan(3)
  })

  test('a chunked body under the limit still parses', async () => {
    const parts = ['{"user', 'name":"r', 'oot","n":', '1}']
    let i = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < parts.length) controller.enqueue(new TextEncoder().encode(parts[i++]))
        else controller.close()
      }
    })
    expect((await parse({ body, headers: { 'content-type': 'application/json' } })).body).toEqual({ username: 'root', n: 1 })
  })

  test('multi-byte characters split across chunks decode intact', async () => {
    const bytes = new TextEncoder().encode('{"name":"Ünï☃"}')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const b of bytes) controller.enqueue(Uint8Array.of(b)) // one byte per chunk
        controller.close()
      }
    })
    expect((await parse({ body, headers: { 'content-type': 'application/json' } })).body).toEqual({ name: 'Ünï☃' })
  })

  test('an empty body is {}, other content types are not read', async () => {
    expect((await parse({ headers: { 'content-type': 'application/json' } })).body).toEqual({})
    const { state, body } = endless(1024)
    expect((await parse({ body, headers: { 'content-type': 'text/plain' } })).body).toEqual({})
    expect(state.pulled).toBeLessThan(3)
  })
})
