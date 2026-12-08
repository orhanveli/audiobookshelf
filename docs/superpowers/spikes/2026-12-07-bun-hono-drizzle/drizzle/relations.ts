import { relations } from "drizzle-orm/relations";
import { users, sessions, apiKeys, libraries, libraryFolders, podcasts, podcastEpisodes, libraryItems, mediaProgresses, series, bookSeries, books, authors, bookAuthors, collections, collectionBooks, playlists, playlistMediaItems, devices, playbackSessions, feeds, feedEpisodes, mediaItemShares } from "./schema";

export const sessionsRelations = relations(sessions, ({one}) => ({
	user: one(users, {
		fields: [sessions.userId],
		references: [users.id]
	}),
}));

export const usersRelations = relations(users, ({many}) => ({
	sessions: many(sessions),
	apiKeys_createdByUserId: many(apiKeys, {
		relationName: "apiKeys_createdByUserId_users_id"
	}),
	apiKeys_userId: many(apiKeys, {
		relationName: "apiKeys_userId_users_id"
	}),
	mediaProgresses: many(mediaProgresses),
	playlists: many(playlists),
	devices: many(devices),
	playbackSessions: many(playbackSessions),
	feeds: many(feeds),
	mediaItemShares: many(mediaItemShares),
}));

export const apiKeysRelations = relations(apiKeys, ({one}) => ({
	user_createdByUserId: one(users, {
		fields: [apiKeys.createdByUserId],
		references: [users.id],
		relationName: "apiKeys_createdByUserId_users_id"
	}),
	user_userId: one(users, {
		fields: [apiKeys.userId],
		references: [users.id],
		relationName: "apiKeys_userId_users_id"
	}),
}));

export const libraryFoldersRelations = relations(libraryFolders, ({one, many}) => ({
	library: one(libraries, {
		fields: [libraryFolders.libraryId],
		references: [libraries.id]
	}),
	libraryItems: many(libraryItems),
}));

export const librariesRelations = relations(libraries, ({many}) => ({
	libraryFolders: many(libraryFolders),
	libraryItems: many(libraryItems),
	series: many(series),
	authors: many(authors),
	collections: many(collections),
	playlists: many(playlists),
	playbackSessions: many(playbackSessions),
}));

export const podcastEpisodesRelations = relations(podcastEpisodes, ({one}) => ({
	podcast: one(podcasts, {
		fields: [podcastEpisodes.podcastId],
		references: [podcasts.id]
	}),
}));

export const podcastsRelations = relations(podcasts, ({many}) => ({
	podcastEpisodes: many(podcastEpisodes),
}));

export const libraryItemsRelations = relations(libraryItems, ({one}) => ({
	libraryFolder: one(libraryFolders, {
		fields: [libraryItems.libraryFolderId],
		references: [libraryFolders.id]
	}),
	library: one(libraries, {
		fields: [libraryItems.libraryId],
		references: [libraries.id]
	}),
}));

export const mediaProgressesRelations = relations(mediaProgresses, ({one}) => ({
	user: one(users, {
		fields: [mediaProgresses.userId],
		references: [users.id]
	}),
}));

export const seriesRelations = relations(series, ({one, many}) => ({
	library: one(libraries, {
		fields: [series.libraryId],
		references: [libraries.id]
	}),
	bookSeries: many(bookSeries),
}));

export const bookSeriesRelations = relations(bookSeries, ({one}) => ({
	series: one(series, {
		fields: [bookSeries.seriesId],
		references: [series.id]
	}),
	book: one(books, {
		fields: [bookSeries.bookId],
		references: [books.id]
	}),
}));

export const booksRelations = relations(books, ({many}) => ({
	bookSeries: many(bookSeries),
	bookAuthors: many(bookAuthors),
	collectionBooks: many(collectionBooks),
}));

export const authorsRelations = relations(authors, ({one, many}) => ({
	library: one(libraries, {
		fields: [authors.libraryId],
		references: [libraries.id]
	}),
	bookAuthors: many(bookAuthors),
}));

export const bookAuthorsRelations = relations(bookAuthors, ({one}) => ({
	author: one(authors, {
		fields: [bookAuthors.authorId],
		references: [authors.id]
	}),
	book: one(books, {
		fields: [bookAuthors.bookId],
		references: [books.id]
	}),
}));

export const collectionsRelations = relations(collections, ({one, many}) => ({
	library: one(libraries, {
		fields: [collections.libraryId],
		references: [libraries.id]
	}),
	collectionBooks: many(collectionBooks),
}));

export const collectionBooksRelations = relations(collectionBooks, ({one}) => ({
	collection: one(collections, {
		fields: [collectionBooks.collectionId],
		references: [collections.id]
	}),
	book: one(books, {
		fields: [collectionBooks.bookId],
		references: [books.id]
	}),
}));

export const playlistsRelations = relations(playlists, ({one, many}) => ({
	user: one(users, {
		fields: [playlists.userId],
		references: [users.id]
	}),
	library: one(libraries, {
		fields: [playlists.libraryId],
		references: [libraries.id]
	}),
	playlistMediaItems: many(playlistMediaItems),
}));

export const playlistMediaItemsRelations = relations(playlistMediaItems, ({one}) => ({
	playlist: one(playlists, {
		fields: [playlistMediaItems.playlistId],
		references: [playlists.id]
	}),
}));

export const devicesRelations = relations(devices, ({one, many}) => ({
	user: one(users, {
		fields: [devices.userId],
		references: [users.id]
	}),
	playbackSessions: many(playbackSessions),
}));

export const playbackSessionsRelations = relations(playbackSessions, ({one}) => ({
	library: one(libraries, {
		fields: [playbackSessions.libraryId],
		references: [libraries.id]
	}),
	device: one(devices, {
		fields: [playbackSessions.deviceId],
		references: [devices.id]
	}),
	user: one(users, {
		fields: [playbackSessions.userId],
		references: [users.id]
	}),
}));

export const feedsRelations = relations(feeds, ({one, many}) => ({
	user: one(users, {
		fields: [feeds.userId],
		references: [users.id]
	}),
	feedEpisodes: many(feedEpisodes),
}));

export const feedEpisodesRelations = relations(feedEpisodes, ({one}) => ({
	feed: one(feeds, {
		fields: [feedEpisodes.feedId],
		references: [feeds.id]
	}),
}));

export const mediaItemSharesRelations = relations(mediaItemShares, ({one}) => ({
	user: one(users, {
		fields: [mediaItemShares.userId],
		references: [users.id]
	}),
}));