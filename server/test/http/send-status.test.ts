import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { entityTag } from '../../src/http/etag'
import { sendNoContent } from '../../src/http/send-status'

describe('sendNoContent (Express res.sendStatus(204))', () => {
  test('204, empty body, the ETag of the dropped "No Content" text, no content headers', async () => {
    const app = new Hono().get('/x', (c) => sendNoContent(c))
    const res = await app.request('/x')
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(res.headers.get('etag')).toBe(entityTag(new TextEncoder().encode('No Content')))
    expect(res.headers.get('etag')).toBe('W/"a-bAsFyilMr4Ra1hIU5PyoyFRunpI"') // what legacy sent in the contract run
    expect(res.headers.get('content-type')).toBeNull()
    expect(res.headers.get('content-length')).toBeNull()
  })
})
