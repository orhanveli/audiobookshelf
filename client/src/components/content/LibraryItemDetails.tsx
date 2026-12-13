import { Link } from '@tanstack/react-router'
import { Fragment, type ReactNode } from 'react'
import type { ExpandedBookMedia } from '@/api/types/item-page'
import type { LibraryItem } from '@/api/types/library-item'
import { encode } from '@/lib/encode'
import { bytesPretty, elapsedPretty, elapsedPrettyExtended } from '@/lib/format'
import { useStrings } from '@/lib/i18n'

const labelCol = 'w-34 min-w-34 sm:w-34 sm:min-w-34 break-words'

function Row({ label, children, paragraph, className }: { label: string; children: ReactNode; paragraph?: boolean; className?: string }) {
  return (
    <div role={paragraph ? 'paragraph' : undefined} className={className ?? 'flex py-0.5'}>
      <div className={labelCol}>
        <span className="text-white/60 uppercase text-sm">{label}</span>
      </div>
      {children}
    </div>
  )
}

/** Legacy `content/LibraryItemDetails.vue`: narrators, year, publisher, podcast type, genres, tags, language, duration, size. */
export function LibraryItemDetails({ libraryItem }: { libraryItem: LibraryItem }) {
  const strings = useStrings()
  const libraryId = libraryItem.libraryId
  const bookshelf = `/library/${libraryId}/bookshelf`
  const filterLink = (group: string, value: string) => (
    // Legacy linked `?filter=<group>.<$encode(value)>` and Vue Router decoded it: the search holds the bare base64 (the router encodes it once).
    <Link to={bookshelf} search={{ filter: `${group}.${decodeURIComponent(encode(value))}` }} className="hover:underline">
      {value}
    </Link>
  )
  const linkList = (group: string, values: string[]) =>
    values.map((value, index) => (
      <Fragment key={value}>
        {filterLink(group, value)}
        {index < values.length - 1 && <span>,&nbsp;</span>}
      </Fragment>
    ))

  const isPodcast = libraryItem.mediaType === 'podcast'
  const media = libraryItem.media
  const book = libraryItem.mediaType === 'book' ? (libraryItem.media as ExpandedBookMedia) : null
  const tracks = book?.tracks || []
  const podcastEpisodes = libraryItem.mediaType === 'podcast' ? libraryItem.media.episodes || [] : []
  const metadata = media.metadata
  const narrators = (book && book.metadata.narrators) || []
  const publishedYear = book?.metadata.publishedYear
  const publisher = book?.metadata.publisher || ''
  const podcastType = libraryItem.mediaType === 'podcast' ? libraryItem.media.metadata.type : null
  const genres = metadata.genres || []
  const tags = media.tags || []
  const language = metadata.language || null
  const totalPodcastDuration = podcastEpisodes.reduce((total, ep) => total + (ep.duration || 0), 0)
  // Legacy also checks `this.audioFile`, which this component never defines.
  const durationPretty = isPodcast ? elapsedPrettyExtended(totalPodcastDuration) : !tracks.length ? 'N/A' : elapsedPretty(book?.duration ?? 0)

  return (
    <div>
      {narrators.length > 0 && (
        <Row label={strings.LabelNarrators} className="flex py-0.5 mt-4">
          <div className="max-w-[calc(100vw-10rem)] overflow-hidden text-ellipsis">{linkList('narrators', narrators)}</div>
        </Row>
      )}
      {publishedYear && (
        <Row label={strings.LabelPublishYear} paragraph>
          <div>{publishedYear}</div>
        </Row>
      )}
      {publisher && (
        <Row label={strings.LabelPublisher} paragraph>
          <div>{filterLink('publishers', publisher)}</div>
        </Row>
      )}
      {podcastType && (
        <Row label={strings.LabelPodcastType} paragraph>
          <div className="capitalize">{podcastType}</div>
        </Row>
      )}
      {genres.length > 0 && (
        <Row label={strings.LabelGenres}>
          <div className="max-w-[calc(100vw-10rem)] overflow-hidden text-ellipsis">{linkList('genres', genres)}</div>
        </Row>
      )}
      {tags.length > 0 && (
        <Row label={strings.LabelTags}>
          <div className="max-w-[calc(100vw-10rem)] overflow-hidden text-ellipsis">{linkList('tags', tags)}</div>
        </Row>
      )}
      {language && (
        <Row label={strings.LabelLanguage}>
          <div>{filterLink('languages', language)}</div>
        </Row>
      )}
      {(tracks.length > 0 || (isPodcast && totalPodcastDuration > 0)) && (
        <Row label={strings.LabelDuration} paragraph>
          <div>{durationPretty}</div>
        </Row>
      )}
      <Row label={strings.LabelSize} paragraph>
        <div>{bytesPretty(media.size ?? 0)}</div>
      </Row>
    </div>
  )
}
