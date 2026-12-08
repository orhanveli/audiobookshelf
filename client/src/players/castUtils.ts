import type { LibraryItem } from '@/api/types/library-item'
import { chromeCast, type AudiobookChapterMediaMetadata, type CastImage, type CastLoadRequest, type CastContainerMetadata, type CastSession, type MusicTrackMediaMetadata } from '@/lib/chromecast'
import type AudioTrack from './AudioTrack'

// Port of legacy `players/castUtils.js`.

function getMediaInfoFromTrack(libraryItem: LibraryItem, castImage: CastImage, track: AudioTrack) {
  const { media } = chromeCast()
  let metadata: MusicTrackMediaMetadata | AudiobookChapterMediaMetadata
  if (libraryItem.mediaType === 'podcast') {
    const m = new media.MusicTrackMediaMetadata()
    m.albumArtist = libraryItem.media.metadata.author
    m.artist = libraryItem.media.metadata.author
    m.title = track.title
    m.albumName = libraryItem.media.metadata.title
    m.images = [castImage]
    metadata = m
  } else {
    // https://developers.google.com/cast/docs/reference/web_sender/chrome.cast.media.AudiobookChapterMediaMetadata
    const m = new media.AudiobookChapterMediaMetadata()
    m.bookTitle = libraryItem.media.metadata.title
    m.chapterNumber = track.index
    m.chapterTitle = track.title
    m.images = [castImage]
    m.title = track.title
    m.subtitle = libraryItem.media.metadata.title
    metadata = m
  }

  const mediainfo = new media.MediaInfo(track.fullContentUrl, track.mimeType)
  mediainfo.metadata = metadata
  mediainfo.itemId = track.index
  mediainfo.duration = track.duration
  return mediainfo
}

function buildCastMediaInfo(libraryItem: LibraryItem, coverUrl: string, tracks: AudioTrack[]) {
  const castImage = new (chromeCast().Image)(coverUrl)
  return tracks.map((t) => getMediaInfoFromTrack(libraryItem, castImage, t))
}

function buildCastQueueRequest(libraryItem: LibraryItem, coverUrl: string, tracks: AudioTrack[], startTime: number) {
  const { media } = chromeCast()
  const mediaInfoItems = buildCastMediaInfo(libraryItem, coverUrl, tracks)

  let containerMetadata: CastContainerMetadata
  let queueType = media.QueueType.AUDIOBOOK
  if (libraryItem.mediaType === 'podcast') {
    queueType = media.QueueType.PODCAST_SERIES
    containerMetadata = new media.ContainerMetadata(media.ContainerType.GENERIC_CONTAINER)
    containerMetadata.title = libraryItem.media.metadata.title
  } else {
    containerMetadata = new media.AudiobookContainerMetadata()
    containerMetadata.authors = libraryItem.media.metadata.authors?.map((a) => a.name)
    containerMetadata.narrators = libraryItem.media.metadata.narrators || []
    containerMetadata.publisher = libraryItem.media.metadata.publisher || undefined
    containerMetadata.title = libraryItem.media.metadata.title
  }

  const mediaQueueItems = mediaInfoItems.map((mi) => new media.QueueItem(mi))

  // Find track to start playback and calculate track start offset
  const track = tracks.find((at) => at.startOffset <= startTime && at.startOffset + at.duration > startTime)
  const trackStartIndex = track ? track.index - 1 : 0
  const trackStartTime = Math.floor(track ? startTime - track.startOffset : 0)

  const queueData = new media.QueueData(libraryItem.id, libraryItem.media.metadata.title, '', false, mediaQueueItems, trackStartIndex, trackStartTime)
  queueData.containerMetadata = containerMetadata
  queueData.queueType = queueType
  return queueData
}

export function castLoadMedia(castSession: Pick<CastSession, 'loadMedia'>, request: CastLoadRequest): Promise<boolean> {
  return new Promise((resolve) => {
    castSession.loadMedia(request).then(
      () => resolve(true),
      (reason) => {
        console.error('Load media failed', reason)
        resolve(false)
      }
    )
  })
}

export function buildCastLoadRequest(libraryItem: LibraryItem, coverUrl: string, tracks: AudioTrack[], startTime: number, autoplay: boolean, playbackRate: number): CastLoadRequest {
  const request = new (chromeCast().media.LoadRequest)()

  request.queueData = buildCastQueueRequest(libraryItem, coverUrl, tracks, startTime)
  request.currentTime = request.queueData.startTime

  request.autoplay = autoplay
  request.playbackRate = playbackRate
  return request
}
