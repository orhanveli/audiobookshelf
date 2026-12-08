import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import AudioTrack from './AudioTrack'
import { buildCastLoadRequest, castLoadMedia } from './castUtils'
import { installFakeCast } from './testing/fake-cast'

let fake: ReturnType<typeof installFakeCast>
beforeEach(() => (fake = installFakeCast()))
afterEach(() => fake.uninstall())

const cover = 'https://abs.example/audiobookshelf/api/items/li1/cover?ts=1'
const url = (session: string, index: number) => `${window.location.origin}${routerBasePath}/public/session/${session}/track/${index}`

const book = {
  id: 'li1',
  mediaType: 'book',
  media: {
    metadata: { title: 'Book', authors: [{ id: 'a1', name: 'Author One' }], narrators: ['Narrator'], publisher: null },
    chapters: [
      { id: 0, start: 0, end: 60, title: 'Ch 1' },
      { id: 1, start: 60, end: 200, title: 'Ch 2' }
    ]
  }
} as unknown as LibraryItem

const podcast = {
  id: 'li2',
  mediaType: 'podcast',
  media: { metadata: { title: 'Show', author: 'Host' } }
} as unknown as LibraryItem

describe('buildCastLoadRequest', () => {
  it('builds the legacy audiobook queue for a 2-track book', () => {
    const tracks = [new AudioTrack({ index: 1, startOffset: 0, duration: 100, title: 'Track 1', contentUrl: '/api/items/li1/file/1', mimeType: 'audio/mpeg' }, 'sess1', routerBasePath), new AudioTrack({ index: 2, startOffset: 100, duration: 100, title: 'Track 2', contentUrl: '/api/items/li1/file/2', mimeType: 'audio/mpeg' }, 'sess1', routerBasePath)]
    const request = buildCastLoadRequest(book, cover, tracks, 150.7, true, 1.5)

    const image = { url: cover }
    const media = (t: AudioTrack) => ({
      contentId: url('sess1', t.index),
      contentType: 'audio/mpeg',
      metadata: { bookTitle: 'Book', chapterNumber: t.index, chapterTitle: t.title, images: [image], title: t.title, subtitle: 'Book' },
      itemId: t.index,
      duration: 100
    })
    expect(request).toEqual({
      queueData: {
        id: 'li1',
        name: 'Book',
        description: '',
        repeatMode: false,
        items: [{ media: media(tracks[0]) }, { media: media(tracks[1]) }],
        startIndex: 1,
        startTime: 50,
        containerMetadata: { authors: ['Author One'], narrators: ['Narrator'], publisher: undefined, title: 'Book' },
        queueType: 'AUDIOBOOK'
      },
      currentTime: 50,
      autoplay: true,
      playbackRate: 1.5
    })
    expect(request.queueData!.items.map((i) => i.media.itemId)).toEqual([1, 2])
  })

  it('starts at the first track when no track holds the start time', () => {
    const tracks = [new AudioTrack({ index: 1, startOffset: 0, duration: 100, title: 'Track 1', contentUrl: '/x', mimeType: 'audio/mpeg' }, 's', routerBasePath)]
    const request = buildCastLoadRequest(book, cover, tracks, 500, false, 1)
    expect(request.queueData).toMatchObject({ startIndex: 0, startTime: 0 })
    expect(request.currentTime).toBe(0)
    expect(request.autoplay).toBe(false)
  })

  it('builds the legacy podcast queue for an episode', () => {
    const tracks = [new AudioTrack({ index: 1, startOffset: 0, duration: 1800, title: 'Episode 1', contentUrl: '/api/items/li2/file/9', mimeType: 'audio/mp4' }, 'sess2', routerBasePath)]
    const request = buildCastLoadRequest(podcast, cover, tracks, 30, true, 1)
    expect(request).toEqual({
      queueData: {
        id: 'li2',
        name: 'Show',
        description: '',
        repeatMode: false,
        items: [
          {
            media: {
              contentId: url('sess2', 1),
              contentType: 'audio/mp4',
              metadata: { albumArtist: 'Host', artist: 'Host', title: 'Episode 1', albumName: 'Show', images: [{ url: cover }] },
              itemId: 1,
              duration: 1800
            }
          }
        ],
        startIndex: 0,
        startTime: 30,
        containerMetadata: { containerType: 0, title: 'Show' },
        queueType: 'PODCAST_SERIES'
      },
      currentTime: 30,
      autoplay: true,
      playbackRate: 1
    })
  })
})

describe('castLoadMedia', () => {
  it('resolves true on load and false on failure', async () => {
    expect(await castLoadMedia(fake.session, {})).toBe(true)
    fake.session.loadMedia.mockReturnValueOnce(Promise.reject(new Error('no')))
    const err = console.error
    console.error = () => {}
    expect(await castLoadMedia(fake.session, {})).toBe(false)
    console.error = err
  })
})
