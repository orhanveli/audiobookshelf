import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { StubHandler } from '.'

const coverJpg = readFileSync(path.resolve(import.meta.dir, '../fixtures/media/books/Author Two/Book Solo/cover.jpg'))

/**
 * A custom metadata provider (`docs/api/custom-metadata-provider-specification.yaml`) at `{{stubOrigin}}/metadata`. It echoes
 * what the server sent (query, author, isbn, mediaType, Authorization) into the match, so a case also compares the request,
 * and mixes value types legacy's adapter converts or drops. The first match's cover is this stub's own `/metadata/cover.jpg`, so a
 * quick match that downloads it stays on the machine (SSRF refuses it unless the case whitelists 127.0.0.1).
 */
const search: StubHandler = (req) => {
  const url = new URL(req.url)
  const q = url.searchParams
  return Response.json({
    matches: [
      {
        title: q.get('query'),
        subtitle: `mediaType=${q.get('mediaType')} author=${q.get('author')} isbn=${q.get('isbn')} auth=${req.headers.get('authorization')}`,
        author: ['Stub', 'Author'],
        narrator: { not: 'a string' },
        publishedYear: 2001,
        description: '<p>Stub <b>book</b><script>alert(1)</script></p>',
        cover: `${url.origin}/metadata/cover.jpg`,
        isbn: 9780000000001,
        genres: ' Fantasy, ,Epic,Fantasy',
        tags: ['a', ' b ', 'a', ''],
        series: [{ series: 'Stub Saga', sequence: 2 }, { series: 7 }],
        language: 'English',
        duration: '3600'
      },
      { title: 'Second', cover: 'https://covers.stub.test/one.jpg', duration: null, extra: 'dropped' }
    ]
  })
}

export const routes: Record<string, StubHandler> = {
  'GET /metadata/search': search,
  'GET /metadata/cover.jpg': () => new Response(coverJpg, { headers: { 'content-type': 'image/jpeg' } })
}
