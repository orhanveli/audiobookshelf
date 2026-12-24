/** One stream as `prober.ts` `parseMediaStreamInfo` builds it (legacy `utils/prober.js:87-125`). */
export interface ProbeStream {
  index: number
  type: string
  codec: string | null
  codec_long: string | null
  codec_time_base: string | null
  time_base: string | null
  bit_rate: number | null
  language: string | null
  title: string | null
  tags?: Record<string, string>
  is_default?: boolean
  profile?: string | null
  is_avc?: boolean
  pix_fmt?: string | null
  frame_rate?: number | null
  width?: number | null
  height?: number | null
  color_range?: string | null
  color_space?: string | null
  color_transfer?: string | null
  color_primaries?: string | null
  channels?: number | null
  sample_rate?: number | null
  channel_layout?: string | null
}

export interface ProbeChapter {
  start: number
  end: number
  title: string
  id: number
}

/** `prober.ts` `parseProbeData`'s result (legacy `cleanedData`, `utils/prober.js:262-300`). */
export interface ParsedProbeData {
  format: string
  duration: number | null
  size: number | null
  sizeMb: number | null
  bit_rate: number | null
  tags: Record<string, string>
  rawTags?: Record<string, string>
  video_stream?: ProbeStream
  audio_stream: ProbeStream | null
  chapters: ProbeChapter[]
}

// Legacy `AudioMetaTags` fields in constructor order (`toJSON` walks them in this order), each with the prober tag `setData` reads.
const TAG_SOURCES = [
  ['tagAlbum', 'file_tag_album'],
  ['tagAlbumSort', 'file_tag_albumsort'],
  ['tagArtist', 'file_tag_artist'],
  ['tagArtistSort', 'file_tag_artistsort'],
  ['tagGenre', 'file_tag_genre'],
  ['tagTitle', 'file_tag_title'],
  ['tagTitleSort', 'file_tag_titlesort'],
  ['tagSeries', 'file_tag_series'],
  ['tagSeriesPart', 'file_tag_seriespart'],
  ['tagGrouping', 'file_tag_grouping'],
  ['tagTrack', 'file_tag_track'],
  ['tagDisc', 'file_tag_disc'],
  ['tagSubtitle', 'file_tag_subtitle'],
  ['tagAlbumArtist', 'file_tag_albumartist'],
  ['tagDate', 'file_tag_date'],
  ['tagComposer', 'file_tag_composer'],
  ['tagPublisher', 'file_tag_publisher'],
  ['tagComment', 'file_tag_comment'],
  ['tagDescription', 'file_tag_description'],
  ['tagEncoder', 'file_tag_encoder'],
  ['tagEncodedBy', 'file_tag_encodedby'],
  ['tagIsbn', 'file_tag_isbn'],
  ['tagLanguage', 'file_tag_language'],
  ['tagASIN', 'file_tag_asin'],
  ['tagItunesId', 'file_tag_itunesid'],
  ['tagPodcastType', 'file_tag_podcasttype'],
  ['tagEpisodeType', 'file_tag_episodetype'],
  ['tagOverdriveMediaMarker', 'file_tag_overdrive_media_marker'],
  ['tagOriginalYear', 'file_tag_originalyear'],
  ['tagReleaseCountry', 'file_tag_releasecountry'],
  ['tagReleaseType', 'file_tag_releasetype'],
  ['tagReleaseStatus', 'file_tag_releasestatus'],
  ['tagISRC', 'file_tag_isrc'],
  ['tagMusicBrainzTrackId', 'file_tag_musicbrainz_trackid'],
  ['tagMusicBrainzAlbumId', 'file_tag_musicbrainz_albumid'],
  ['tagMusicBrainzAlbumArtistId', 'file_tag_musicbrainz_albumartistid'],
  ['tagMusicBrainzArtistId', 'file_tag_musicbrainz_artistid'],
  // Not in legacy (upstream #5250)
  ['tagItunesAdvisory', 'file_tag_itunesadvisory'],
  ['tagAbridged', 'file_tag_abridged']
] as const

export type AudioMetaTagKey = (typeof TAG_SOURCES)[number][0]

/** Legacy `"3/10"` or `"3"` (`AudioMetaTags.trackNumAndTotal` / `discNumAndTotal`): fractional numbers truncated. */
function numAndTotal(value: string | null): { number: number | null; total: number | null } {
  const data = { number: null as number | null, total: null as number | null }
  if (value) {
    const parts = value.split('/').map((part) => Number(part))
    data.number = !isNaN(parts[0]!) ? Math.trunc(parts[0]!) : null
    if (parts.length > 1) data.total = !isNaN(parts[1]!) ? parts[1]! : null
  }
  return data
}

/** Legacy `objects/metadata/AudioMetaTags.js` as the prober uses it: `setData`, `toJSON`, the track and disc getters. */
export class AudioMetaTags {
  readonly tags = Object.fromEntries(TAG_SOURCES.map(([key]) => [key, null])) as Record<AudioMetaTagKey, string | null>

  setData(payload: Record<string, string>): void {
    for (const [key, source] of TAG_SOURCES) this.tags[key] = payload[source] || null
  }

  /** Only the tags that are set. */
  toJSON(): Partial<Record<AudioMetaTagKey, string>> {
    return Object.fromEntries(TAG_SOURCES.filter(([key]) => this.tags[key]).map(([key]) => [key, this.tags[key]]))
  }

  get trackNumber() {
    return numAndTotal(this.tags.tagTrack).number
  }
  get trackTotal() {
    return numAndTotal(this.tags.tagTrack).total
  }
  get discNumber() {
    return numAndTotal(this.tags.tagDisc).number
  }
  get discTotal() {
    return numAndTotal(this.tags.tagDisc).total
  }
}

/** Legacy `scanner/MediaProbeData.js`: fields in legacy's order (the JSON key order), `setData` from the prober. */
export class MediaProbeData {
  embeddedCoverArt: string | null = null
  format: string | null = null
  duration: number | null = null
  size: number | null = null
  audioStream: ProbeStream | null = null
  videoStream: ProbeStream | null = null
  bitRate: number | null = null
  codec: string | null = null
  timeBase: string | null = null
  language: string | null = null
  channelLayout: string | null = null
  channels: number | null = null
  sampleRate: number | null = null
  chapters: ProbeChapter[] = []
  audioMetaTags: AudioMetaTags | null = null
  // Never set by legacy `setData`; kept for the shape.
  trackNumber: number | null = null
  trackTotal: number | null = null
  discNumber: number | null = null
  discTotal: number | null = null

  /** With no audio stream this throws a TypeError, as legacy does (the prober's catch answers it as `{ error }`). */
  setData(data: ParsedProbeData): void {
    this.embeddedCoverArt = data.video_stream?.codec || null
    this.format = data.format
    this.duration = data.duration
    this.size = data.size

    this.audioStream = data.audio_stream
    this.videoStream = this.embeddedCoverArt ? null : data.video_stream || null

    const audio = this.audioStream as ProbeStream
    this.bitRate = audio.bit_rate || data.bit_rate
    this.codec = audio.codec
    this.timeBase = audio.time_base
    this.language = audio.language
    this.channelLayout = audio.channel_layout ?? null
    this.channels = audio.channels ?? null
    this.sampleRate = audio.sample_rate ?? null
    this.chapters = data.chapters || []

    this.audioMetaTags = new AudioMetaTags()
    this.audioMetaTags.setData(data.tags)
  }
}
