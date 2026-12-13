import type { ExpandedBook, ExpandedCollection, ExpandedPlaylist } from '@/api/types/collections'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'

const fileMeta = { filename: 'a.mp3', ext: '.mp3', path: '/books/a.mp3', relPath: 'a.mp3', size: 1, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 }

/** An expanded book with one track (playable unless `tracks: []`). */
export function makeBook(id: string, title: string, overrides: { duration?: number; tracks?: unknown[]; libraryId?: string } = {}): ExpandedBook {
  return {
    id,
    ino: id,
    libraryId: overrides.libraryId ?? 'lib1',
    folderId: 'f1',
    path: `/books/${id}`,
    relPath: id,
    isFile: false,
    mtimeMs: 0,
    ctimeMs: 0,
    birthtimeMs: 0,
    addedAt: 0,
    updatedAt: 0,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    media: {
      id: `${id}-media`,
      libraryItemId: id,
      coverPath: `/covers/${id}.jpg`,
      tags: [],
      duration: overrides.duration ?? 3600,
      tracks: (overrides.tracks ?? [{ index: 1, startOffset: 0, duration: 3600, title: 'a', contentUrl: '/a', mimeType: 'audio/mpeg', metadata: fileMeta }]) as ExpandedBook['media']['tracks'],
      metadata: { title, subtitle: null, authors: [{ id: 'au1', name: 'Author A' }], narrators: [], series: [{ id: 'se1', name: 'Saga', sequence: '1' }], genres: [], publishedYear: null, publishedDate: null, publisher: null, description: null, isbn: null, asin: null, language: null, explicit: false, abridged: false }
    }
  } as ExpandedBook
}

export function makeCollection(overrides: Partial<ExpandedCollection> = {}): ExpandedCollection {
  return { id: 'col1', libraryId: 'lib1', name: 'My Collection', description: 'Collection description', books: [makeBook('b1', 'Book One'), makeBook('b2', 'Book Two'), makeBook('b3', 'Book Three')], lastUpdate: 0, createdAt: 0, rssFeed: null, ...overrides }
}

export function makeEpisode(id: string, title: string): PodcastEpisode {
  return { libraryItemId: 'pod1', podcastId: 'p1', id, index: null, season: null, episode: null, episodeType: null, title, subtitle: null, description: null, enclosure: null, guid: null, pubDate: null, chapters: [], audioFile: { duration: 120 } as PodcastEpisode['audioFile'], publishedAt: 0, addedAt: 0, updatedAt: 0, duration: 120 }
}

export function makePodcast(episodes: PodcastEpisode[]): LibraryItem {
  return {
    ...makeBook('pod1', 'Pod'),
    mediaType: 'podcast',
    media: {
      id: 'pod1-media',
      libraryItemId: 'pod1',
      coverPath: null,
      tags: [],
      episodes,
      autoDownloadEpisodes: false,
      autoDownloadSchedule: null,
      lastEpisodeCheck: 0,
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 0,
      metadata: { title: 'Pod', author: 'Host', description: null, releaseDate: null, genres: [], feedUrl: null, imageUrl: null, itunesPageUrl: null, itunesId: null, itunesArtistId: null, explicit: false, language: null, type: 'episodic' }
    }
  } as unknown as LibraryItem
}

export function makePlaylist(overrides: Partial<ExpandedPlaylist> = {}): ExpandedPlaylist {
  const b1 = makeBook('b1', 'Book One')
  const ep = makeEpisode('e1', 'Episode One')
  const pod = makePodcast([ep])
  return {
    id: 'pl1',
    libraryId: 'lib1',
    userId: 'root-id',
    name: 'My Playlist',
    description: 'Playlist description',
    coverPath: null,
    items: [
      { libraryItemId: 'b1', episodeId: null, libraryItem: b1 },
      { libraryItemId: 'pod1', episodeId: 'e1', libraryItem: pod, episode: ep }
    ],
    lastUpdate: 0,
    createdAt: 0,
    ...overrides
  }
}
