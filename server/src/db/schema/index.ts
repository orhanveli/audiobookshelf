export * from './migrationsMeta'
export * from './users'
export * from './sessions'
export * from './apiKeys'
export * from './libraries'
export * from './libraryFolders'
export * from './books'
export * from './podcasts'
export * from './podcastEpisodes'
export * from './libraryItems'
export * from './mediaProgresses'
export * from './series'
export * from './bookSeries'
export * from './authors'
export * from './bookAuthors'
export * from './collections'
export * from './collectionBooks'
export * from './playlists'
export * from './playlistMediaItems'
export * from './devices'
export * from './playbackSessions'
export * from './feeds'
export * from './feedEpisodes'
export * from './settings'
export * from './customMetadataProviders'
export * from './mediaItemShares'

// Row types live with the schema so services and the HTTP layer import them from here, not from each other.
import type { libraries } from './libraries'
import type { libraryFolders } from './libraryFolders'
import type { users } from './users'
export type UserRow = typeof users.$inferSelect
export type LibraryRow = typeof libraries.$inferSelect
export type LibraryFolderRow = typeof libraryFolders.$inferSelect
import type { authors } from './authors'
import type { bookAuthors } from './bookAuthors'
import type { books } from './books'
import type { bookSeries } from './bookSeries'
import type { libraryItems } from './libraryItems'
import type { podcastEpisodes } from './podcastEpisodes'
import type { podcasts } from './podcasts'
import type { series } from './series'
export type LibraryItemRow = typeof libraryItems.$inferSelect
export type BookRow = typeof books.$inferSelect
export type PodcastRow = typeof podcasts.$inferSelect
export type PodcastEpisodeRow = typeof podcastEpisodes.$inferSelect
export type AuthorRow = typeof authors.$inferSelect
export type SeriesRow = typeof series.$inferSelect
export type BookAuthorRow = typeof bookAuthors.$inferSelect
export type BookSeriesRow = typeof bookSeries.$inferSelect
import type { feedEpisodes } from './feedEpisodes'
import type { feeds } from './feeds'
import type { mediaItemShares } from './mediaItemShares'
import type { playlistMediaItems } from './playlistMediaItems'
import type { playlists } from './playlists'
export type FeedRow = typeof feeds.$inferSelect
export type FeedEpisodeRow = typeof feedEpisodes.$inferSelect
export type MediaItemShareRow = typeof mediaItemShares.$inferSelect
export type PlaylistRow = typeof playlists.$inferSelect
export type PlaylistMediaItemRow = typeof playlistMediaItems.$inferSelect
