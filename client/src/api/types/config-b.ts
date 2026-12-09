/** `GET /api/custom-metadata-providers` entry. */
export interface CustomMetadataProvider {
  id: string
  name: string
  url: string
  mediaType: string
  authHeaderValue?: string | null
}

/** `GET /api/feeds` entry (legacy `Feed.toOldJSON()`), the fields the RSS feeds page reads. */
export interface RssFeedFull {
  id: string
  slug: string
  entityType: string
  entityId: string
  feedUrl: string
  coverPath: string | null
  updatedAt: number | null
  meta: { title: string; preventIndexing?: boolean; ownerName?: string | null; ownerEmail?: string | null }
  episodes: { id: string; title: string; pubDate?: string | null }[]
}
