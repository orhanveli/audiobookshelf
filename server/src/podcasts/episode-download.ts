import { extname, posix } from 'node:path'
import type { RssPodcastEpisode } from '../lib/podcast-feed'
import { fitFilename, sanitizeFilename } from '../lib/upload-path'
import type { EpisodeDownloadJSON } from '../ports'
import type { LibraryItemExpanded, PodcastExpanded } from '../services/library-items'

/** Legacy `globals.SupportedAudioTypes` (`utils/globals.js:3`). */
const SUPPORTED_AUDIO_TYPES = ['m4b', 'mp3', 'm4a', 'flac', 'opus', 'ogg', 'oga', 'mp4', 'aac', 'wma', 'aiff', 'aif', 'wav', 'webm', 'webma', 'mka', 'awb', 'caf', 'mpg', 'mpeg']

/** Legacy `objects/PodcastEpisodeDownload`. */
export class PodcastEpisodeDownload {
  isFinished = false
  failed = false
  appendRandomId = false
  targetFilename: string
  /** Of the file while it downloads: scans and the watcher ignore dot files. The same for the same title, so the next download replaces one that a crash left. */
  readonly tempFilename: string
  startedAt: number | null = null
  readonly createdAt = Date.now()
  finishedAt: number | null = null

  private constructor(
    readonly id: string,
    readonly rssPodcastEpisode: RssPodcastEpisode,
    readonly url: string,
    readonly libraryItem: LibraryItemExpanded,
    readonly libraryId: string | null,
    readonly isAutoDownload: boolean
  ) {
    this.targetFilename = this.sanitizedFilename()
    const suffix = `.${this.fileExtension}` // last: ffmpeg takes the format from it
    this.tempFilename = fitFilename(`.${this.targetFilename.slice(0, -suffix.length)}`, `.download${suffix}`)
  }

  /** Legacy `setData`; throws like legacy when the URL cannot be decoded (`URIError`) or there is no `enclosure.url` (`TypeError`). */
  static create(ep: RssPodcastEpisode, item: LibraryItemExpanded, isAutoDownload: boolean, libraryId: string | null): PodcastEpisodeDownload {
    const url = ep.enclosure.url
    // legacy keeps an undefined url and throws a TypeError at its `url.split` in the same call
    if (typeof url !== 'string') throw new TypeError(`Episode "${ep.title}" has no enclosure url`)
    const encoded = decodeURIComponent(url) !== url ? url : encodeURI(url) // already encoded, else encode
    return new PodcastEpisodeDownload(crypto.randomUUID(), ep, encoded, item, libraryId, isAutoDownload)
  }

  get libraryItemId(): string | null {
    return this.libraryItem?.id || null
  }
  get episodeTitle(): string {
    return this.rssPodcastEpisode.title
  }
  get targetPath(): string {
    return posix.join(this.libraryItem.path!, this.targetFilename) // a podcast item is always a folder
  }
  get tempPath(): string {
    return posix.join(this.libraryItem.path!, this.tempFilename)
  }
  get targetRelPath(): string {
    return this.targetFilename
  }
  get fileExtension(): string {
    const urlExtension = extname(this.url.split('?')[0]!).substring(1).toLowerCase()
    return SUPPORTED_AUDIO_TYPES.includes(urlExtension) ? urlExtension : 'mp3'
  }
  get pubYear(): number | null {
    if (!this.rssPodcastEpisode.publishedAt) return null
    return new Date(this.rssPodcastEpisode.publishedAt).getFullYear()
  }

  private sanitizedFilename(): string {
    const title = (this.rssPodcastEpisode.title || '').trim()
    const suffix = `${this.appendRandomId ? ` (${this.id})` : ''}.${this.fileExtension}`
    const filename = sanitizeFilename(`${title}${suffix}`) as string // a string in, a string out
    if (!this.appendRandomId || filename.endsWith(suffix)) return filename
    // Too long: the id was cut off, and the name could be that of the file it must differ from. Shorten the title instead.
    return fitFilename((sanitizeFilename(`${title}.${this.fileExtension}`) as string).slice(0, -(this.fileExtension.length + 1)), suffix)
  }

  setAppendRandomId(append: boolean): void {
    this.appendRandomId = append
    this.targetFilename = this.sanitizedFilename()
  }

  setFinished(success: boolean): void {
    this.finishedAt = Date.now()
    this.isFinished = true
    this.failed = !success
  }

  toJSONForClient(): EpisodeDownloadJSON {
    const ep = this.rssPodcastEpisode
    const media = this.libraryItem.media as PodcastExpanded
    return {
      id: this.id,
      episodeDisplayTitle: ep.title ?? null,
      url: this.url,
      libraryItemId: this.libraryItemId!,
      libraryId: this.libraryId || null,
      isFinished: this.isFinished,
      failed: this.failed,
      appendRandomId: this.appendRandomId,
      startedAt: this.startedAt,
      createdAt: this.createdAt,
      finishedAt: this.finishedAt,
      podcastTitle: media.title ?? null,
      podcastExplicit: !!media.explicit,
      season: ep.season ?? null,
      episode: ep.episode ?? null,
      episodeType: ep.episodeType ?? 'full',
      publishedAt: ep.publishedAt ?? null,
      guid: ep.guid ?? null
    }
  }
}
