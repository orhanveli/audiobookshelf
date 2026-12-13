import type { StubHandler } from '.'

/**
 * A custom metadata provider (`legacy/custom-metadata-provider-specification.yaml`) at `{{stubOrigin}}/metadata`. It echoes
 * what the server sent (query, author, isbn, mediaType, Authorization) into the match, so a case also compares the request,
 * and mixes value types legacy's adapter converts or drops.
 */
const search: StubHandler = (req) => {
  const q = new URL(req.url).searchParams
  return Response.json({
    matches: [
      {
        title: q.get('query'),
        subtitle: `mediaType=${q.get('mediaType')} author=${q.get('author')} isbn=${q.get('isbn')} auth=${req.headers.get('authorization')}`,
        author: ['Stub', 'Author'],
        narrator: { not: 'a string' },
        publishedYear: 2001,
        description: '<p>Stub <b>book</b><script>alert(1)</script></p>',
        cover: 'https://covers.stub.test/one.jpg',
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

export const routes: Record<string, StubHandler> = { 'GET /metadata/search': search }
