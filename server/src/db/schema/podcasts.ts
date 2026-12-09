import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { jsonText, sequelizeBool, sequelizeDate, uuid } from '../types'

export const podcasts = sqliteTable('podcasts', {
  id: uuid('id').primaryKey(),
  title: text('title'),
  titleIgnorePrefix: text('titleIgnorePrefix'),
  author: text('author'),
  releaseDate: text('releaseDate'),
  feedURL: text('feedURL'),
  imageURL: text('imageURL'),
  description: text('description'),
  itunesPageURL: text('itunesPageURL'),
  itunesId: text('itunesId'),
  itunesArtistId: text('itunesArtistId'),
  language: text('language'),
  podcastType: text('podcastType'),
  explicit: sequelizeBool('explicit'),
  autoDownloadEpisodes: sequelizeBool('autoDownloadEpisodes'),
  autoDownloadSchedule: text('autoDownloadSchedule'),
  lastEpisodeCheck: sequelizeDate('lastEpisodeCheck'),
  maxEpisodesToKeep: integer('maxEpisodesToKeep'),
  maxNewEpisodesToDownload: integer('maxNewEpisodesToDownload'),
  coverPath: text('coverPath'),
  tags: jsonText<string[]>('tags'),
  genres: jsonText<string[]>('genres'),
  numEpisodes: integer('numEpisodes'),
  createdAt: sequelizeDate('createdAt').notNull(),
  updatedAt: sequelizeDate('updatedAt').notNull()
})
