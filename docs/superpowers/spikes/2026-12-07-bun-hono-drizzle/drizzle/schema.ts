import { sqliteTable, numeric, integer, foreignKey, text, index, real, uniqueIndex } from "drizzle-orm/sqlite-core"
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core"
  import { sql } from "drizzle-orm"

export const migrationsMeta = sqliteTable("migrationsMeta", {
	key: text({ length: 255 }).notNull(),
	value: text({ length: 255 }).notNull(),
});

export const users = sqliteTable("users", {
	id: numeric().primaryKey(),
	username: text({ length: 255 }),
	email: text({ length: 255 }),
	pash: text({ length: 255 }),
	type: text({ length: 255 }),
	token: text({ length: 255 }),
	isActive: integer().default(0),
	isLocked: integer().default(0),
	lastSeen: numeric(),
	permissions: numeric(),
	bookmarks: numeric(),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
});

export const sessions = sqliteTable("sessions", {
	id: numeric().primaryKey(),
	ipAddress: text({ length: 255 }),
	userAgent: text({ length: 255 }),
	refreshToken: text({ length: 255 }).notNull(),
	expiresAt: numeric().notNull(),
	lastRefreshToken: text({ length: 255 }),
	lastRefreshTokenExpiresAt: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().notNull().references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const apiKeys = sqliteTable("apiKeys", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }).notNull(),
	description: text(),
	expiresAt: numeric(),
	lastUsedAt: numeric(),
	isActive: integer().default(0).notNull(),
	permissions: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" } ),
	createdByUserId: numeric().references(() => users.id, { onDelete: "set null", onUpdate: "cascade" } ),
});

export const libraries = sqliteTable("libraries", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	displayOrder: integer(),
	icon: text({ length: 255 }),
	mediaType: text({ length: 255 }),
	provider: text({ length: 255 }),
	lastScan: numeric(),
	lastScanVersion: text({ length: 255 }),
	settings: numeric(),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
});

export const libraryFolders = sqliteTable("libraryFolders", {
	id: numeric().primaryKey(),
	path: text({ length: 255 }),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const books = sqliteTable("books", {
	id: numeric().primaryKey(),
	title: text({ length: 255 }),
	titleIgnorePrefix: text({ length: 255 }),
	subtitle: text({ length: 255 }),
	publishedYear: text({ length: 255 }),
	publishedDate: text({ length: 255 }),
	publisher: text({ length: 255 }),
	description: text(),
	isbn: text({ length: 255 }),
	asin: text({ length: 255 }),
	language: text({ length: 255 }),
	explicit: integer(),
	abridged: integer(),
	coverPath: text({ length: 255 }),
	duration: real(),
	narrators: numeric(),
	audioFiles: numeric(),
	ebookFile: numeric(),
	chapters: numeric(),
	tags: numeric(),
	genres: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
},
(table) => [
	index("books_duration").on(table.duration),
	index("books_published_year").on(table.publishedYear),
	index("books_title").on(table.title),
]);

export const podcasts = sqliteTable("podcasts", {
	id: numeric().primaryKey(),
	title: text({ length: 255 }),
	titleIgnorePrefix: text({ length: 255 }),
	author: text({ length: 255 }),
	releaseDate: text({ length: 255 }),
	feedUrl: text({ length: 255 }),
	imageUrl: text({ length: 255 }),
	description: text(),
	itunesPageUrl: text({ length: 255 }),
	itunesId: text({ length: 255 }),
	itunesArtistId: text({ length: 255 }),
	language: text({ length: 255 }),
	podcastType: text({ length: 255 }),
	explicit: integer(),
	autoDownloadEpisodes: integer(),
	autoDownloadSchedule: text({ length: 255 }),
	lastEpisodeCheck: numeric(),
	maxEpisodesToKeep: integer(),
	maxNewEpisodesToDownload: integer(),
	coverPath: text({ length: 255 }),
	tags: numeric(),
	genres: numeric(),
	numEpisodes: integer(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
});

export const podcastEpisodes = sqliteTable("podcastEpisodes", {
	id: numeric().primaryKey(),
	index: integer(),
	season: text({ length: 255 }),
	episode: text({ length: 255 }),
	episodeType: text({ length: 255 }),
	title: text({ length: 255 }),
	subtitle: text({ length: 1000 }),
	description: text(),
	pubDate: text({ length: 255 }),
	enclosureUrl: text({ length: 255 }),
	enclosureSize: integer(),
	enclosureType: text({ length: 255 }),
	publishedAt: numeric(),
	audioFile: numeric(),
	chapters: numeric(),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	podcastId: numeric().references(() => podcasts.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("podcast_episodes_published_at").on(table.publishedAt),
	index("podcastEpisode_createdAt_podcastId").on(table.createdAt, table.podcastId),
]);

export const libraryItems = sqliteTable("libraryItems", {
	id: numeric().primaryKey(),
	ino: text({ length: 255 }),
	path: text({ length: 255 }),
	relPath: text({ length: 255 }),
	mediaId: numeric(),
	mediaType: text({ length: 255 }),
	isFile: integer(),
	isMissing: integer(),
	isInvalid: integer(),
	mtime: numeric(),
	ctime: numeric(),
	birthtime: numeric(),
	size: integer(),
	lastScan: numeric(),
	lastScanVersion: text({ length: 255 }),
	libraryFiles: numeric(),
	extraData: numeric(),
	title: text({ length: 255 }),
	titleIgnorePrefix: text({ length: 255 }),
	authorNamesFirstLast: text({ length: 255 }),
	authorNamesLastFirst: text({ length: 255 }),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "set null", onUpdate: "cascade" } ),
	libraryFolderId: numeric().references(() => libraryFolders.id, { onDelete: "set null", onUpdate: "cascade" } ),
},
(table) => [
	index("library_items_mtime").on(table.mtime),
	index("library_items_birthtime").on(table.birthtime),
	index("library_items_library_id_media_id_media_type").on(table.libraryId, table.mediaId, table.mediaType),
	index("library_items_library_id_media_type_author_names_last_first").on(table.libraryId, table.mediaType, table.authorNamesLastFirst),
	index("library_items_library_id_media_type_author_names_first_last").on(table.libraryId, table.mediaType, table.authorNamesFirstLast),
	index("library_items_library_id_media_type_title_ignore_prefix").on(table.libraryId, table.mediaType, table.titleIgnorePrefix),
	index("library_items_library_id_media_type_title").on(table.libraryId, table.mediaType, table.title),
	index("library_items_library_id_media_type_created_at").on(table.libraryId, table.mediaType, table.createdAt),
	index("library_items_library_id_media_type_size").on(table.libraryId, table.mediaType, table.size),
	index("library_items_library_id_media_type").on(table.libraryId, table.mediaType),
	index("library_items_media_id").on(table.mediaId),
	index("library_items_created_at").on(table.createdAt),
]);

export const mediaProgresses = sqliteTable("mediaProgresses", {
	id: numeric().primaryKey(),
	mediaItemId: numeric(),
	mediaItemType: text({ length: 255 }),
	duration: real(),
	currentTime: real(),
	isFinished: integer(),
	hideFromContinueListening: integer(),
	ebookLocation: text({ length: 255 }),
	ebookProgress: real(),
	finishedAt: numeric(),
	extraData: numeric(),
	podcastId: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("media_progresses_user_item_finished_time").on(table.userId, table.mediaItemId, table.isFinished, table.currentTime),
	index("media_progresses_updated_at").on(table.updatedAt),
]);

export const series = sqliteTable("series", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	nameIgnorePrefix: text({ length: 255 }),
	description: text(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("series_library_id").on(table.libraryId),
	uniqueIndex("unique_series_name_per_library").on(table.name, table.libraryId),
	index("series_name").on(table.name),
]);

export const bookSeries = sqliteTable("bookSeries", {
	id: numeric().primaryKey(),
	sequence: text({ length: 255 }),
	createdAt: numeric().notNull(),
	bookId: numeric().references(() => books.id, { onDelete: "cascade", onUpdate: "cascade" } ),
	seriesId: numeric().references(() => series.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("book_series_series_book").on(table.seriesId, table.bookId),
	index("bookSeries_seriesId").on(table.seriesId),
]);

export const authors = sqliteTable("authors", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	lastFirst: text({ length: 255 }),
	asin: text({ length: 255 }),
	description: text(),
	imagePath: text({ length: 255 }),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("authors_library_id").on(table.libraryId),
	index("authors_name").on(table.name),
]);

export const bookAuthors = sqliteTable("bookAuthors", {
	id: numeric().primaryKey(),
	createdAt: numeric().notNull(),
	bookId: numeric().references(() => books.id, { onDelete: "cascade", onUpdate: "cascade" } ),
	authorId: numeric().references(() => authors.id, { onDelete: "cascade", onUpdate: "cascade" } ),
},
(table) => [
	index("bookAuthor_authorId").on(table.authorId),
]);

export const collections = sqliteTable("collections", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	description: text(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "set null", onUpdate: "cascade" } ),
});

export const collectionBooks = sqliteTable("collectionBooks", {
	id: numeric().primaryKey(),
	order: integer(),
	createdAt: numeric().notNull(),
	bookId: numeric().references(() => books.id, { onDelete: "cascade", onUpdate: "cascade" } ),
	collectionId: numeric().references(() => collections.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const playlists = sqliteTable("playlists", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	description: text(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	libraryId: numeric().references(() => libraries.id, { onDelete: "set null", onUpdate: "cascade" } ),
	userId: numeric().references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const playlistMediaItems = sqliteTable("playlistMediaItems", {
	id: numeric().primaryKey(),
	mediaItemId: numeric(),
	mediaItemType: text({ length: 255 }),
	order: integer(),
	createdAt: numeric().notNull(),
	playlistId: numeric().references(() => playlists.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const devices = sqliteTable("devices", {
	id: numeric().primaryKey(),
	deviceId: text({ length: 255 }),
	clientName: text({ length: 255 }),
	clientVersion: text({ length: 255 }),
	ipAddress: text({ length: 255 }),
	deviceName: text({ length: 255 }),
	deviceVersion: text({ length: 255 }),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const playbackSessions = sqliteTable("playbackSessions", {
	id: numeric().primaryKey(),
	mediaItemId: numeric(),
	mediaItemType: text({ length: 255 }),
	displayTitle: text({ length: 255 }),
	displayAuthor: text({ length: 255 }),
	duration: real(),
	playMethod: integer(),
	mediaPlayer: text({ length: 255 }),
	startTime: real(),
	currentTime: real(),
	serverVersion: text({ length: 255 }),
	coverPath: text({ length: 255 }),
	timeListening: integer(),
	mediaMetadata: numeric(),
	date: text({ length: 255 }),
	dayOfWeek: text({ length: 255 }),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "set null", onUpdate: "cascade" } ),
	deviceId: numeric().references(() => devices.id, { onDelete: "set null", onUpdate: "cascade" } ),
	libraryId: numeric().references(() => libraries.id, { onDelete: "set null", onUpdate: "cascade" } ),
});

export const feeds = sqliteTable("feeds", {
	id: numeric().primaryKey(),
	slug: text({ length: 255 }),
	entityType: text({ length: 255 }),
	entityId: numeric(),
	entityUpdatedAt: numeric(),
	serverAddress: text({ length: 255 }),
	feedUrl: text({ length: 255 }),
	imageUrl: text({ length: 255 }),
	siteUrl: text({ length: 255 }),
	title: text({ length: 255 }),
	description: text(),
	author: text({ length: 255 }),
	podcastType: text({ length: 255 }),
	language: text({ length: 255 }),
	ownerName: text({ length: 255 }),
	ownerEmail: text({ length: 255 }),
	explicit: integer(),
	preventIndexing: integer(),
	coverPath: text({ length: 255 }),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "set null", onUpdate: "cascade" } ),
});

export const feedEpisodes = sqliteTable("feedEpisodes", {
	id: numeric().primaryKey(),
	title: text({ length: 255 }),
	author: text({ length: 255 }),
	description: text(),
	siteUrl: text({ length: 255 }),
	enclosureUrl: text({ length: 255 }),
	enclosureType: text({ length: 255 }),
	enclosureSize: integer(),
	pubDate: text({ length: 255 }),
	season: text({ length: 255 }),
	episode: text({ length: 255 }),
	episodeType: text({ length: 255 }),
	duration: real(),
	filePath: text({ length: 255 }),
	explicit: integer(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	feedId: numeric().references(() => feeds.id, { onDelete: "cascade", onUpdate: "cascade" } ),
});

export const settings = sqliteTable("settings", {
	key: text({ length: 255 }).primaryKey(),
	value: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
});

export const customMetadataProviders = sqliteTable("customMetadataProviders", {
	id: numeric().primaryKey(),
	name: text({ length: 255 }),
	mediaType: text({ length: 255 }),
	url: text({ length: 255 }),
	authHeaderValue: text({ length: 255 }),
	extraData: numeric(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
});

export const mediaItemShares = sqliteTable("mediaItemShares", {
	id: numeric().primaryKey(),
	mediaItemId: numeric(),
	mediaItemType: text({ length: 255 }),
	slug: text({ length: 255 }),
	pash: text({ length: 255 }),
	expiresAt: numeric(),
	extraData: numeric(),
	isDownloadable: integer(),
	createdAt: numeric().notNull(),
	updatedAt: numeric().notNull(),
	userId: numeric().references(() => users.id, { onDelete: "set null", onUpdate: "cascade" } ),
});

