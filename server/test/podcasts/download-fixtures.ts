import { createServer, type AddressInfo, type Socket } from 'node:net'
import type { RssPodcastEpisode } from '../../src/lib/podcast-feed'
import type { LibraryItemExpanded } from '../../src/services/library-items'

/** A podcast item at `/podcasts/Show` with the media fields the download reads; `media` overrides merge in. */
export function podcastItem(media: Record<string, unknown> = {}, path = '/podcasts/Show'): LibraryItemExpanded {
  return {
    id: 'item-1',
    libraryId: 'lib-1',
    path,
    media: { id: 'pod-1', title: 'Show', author: 'Host', explicit: true, genres: ['A', 'B'], language: 'en', itunesId: '123', podcastType: 'episodic', podcastEpisodes: [], ...media }
  } as unknown as LibraryItemExpanded
}

/** An RSS episode with every field the download reads; overrides merge in. */
export function rssEpisode(overrides: Partial<RssPodcastEpisode> = {}): RssPodcastEpisode {
  return {
    title: 'Episode 1',
    subtitle: 'Sub',
    description: 'Desc',
    descriptionPlain: 'Desc',
    pubDate: 'Tue, 01 Oct 2024 10:00:00 GMT',
    episodeType: 'full',
    season: '2',
    episode: '7',
    author: '',
    duration: '',
    durationSeconds: null,
    explicit: '',
    publishedAt: Date.parse('2024-10-01T10:00:00Z'),
    enclosure: { url: 'https://feed.test/ep1.mp3', type: 'audio/mpeg', length: '1000' },
    guid: 'guid-1',
    chaptersUrl: null,
    chaptersType: null,
    chapters: [],
    ...overrides
  }
}

const HALF = 2000
const HALF_BODY = Buffer.alloc(HALF, 1)
const answer = (header: string, ...body: Buffer[]) => Buffer.concat([Buffer.from(['HTTP/1.1 200 OK', 'Content-Type: audio/mpeg', 'Connection: close', header, '', ''].join('\r\n')), ...body])
const BROKEN_ANSWERS: Record<string, (socket: Socket) => void> = {
  '/dropped.mp3': (s) => void s.end(answer(`Content-Length: ${HALF * 2}`, HALF_BODY)),
  '/reset.mp3': (s) => {
    s.write(answer(`Content-Length: ${HALF * 2}`, HALF_BODY))
    setTimeout(() => s.resetAndDestroy(), 50)
  },
  '/stalled.mp3': (s) => void s.write(answer(`Content-Length: ${HALF * 2}`, HALF_BODY)),
  '/chunked-dropped.mp3': (s) => void s.end(answer('Transfer-Encoding: chunked', Buffer.from(`${HALF.toString(16)}\r\n`), HALF_BODY, Buffer.from('\r\n'))),
  '/no-length.mp3': (s) => void s.end(answer('Accept-Ranges: none', HALF_BODY)),
  '/short-length.mp3': (s) => void s.end(answer(`Content-Length: ${HALF}`, HALF_BODY, HALF_BODY))
}

export interface BrokenFeed {
  url(path: string): string
  stop(): void
}

/** A raw HTTP server: its responses lie about their length, stop midway or break off (`BROKEN_ANSWERS`), which `Bun.serve` cannot do. */
export async function brokenFeed(): Promise<BrokenFeed> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('data', (data) => {
      const path = data.toString().split(' ')[1] ?? ''
      if (Object.hasOwn(BROKEN_ANSWERS, path)) BROKEN_ANSWERS[path]!(socket)
      else socket.destroy()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: (path) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
    stop() {
      for (const socket of sockets) socket.destroy()
      server.close()
    }
  }
}
