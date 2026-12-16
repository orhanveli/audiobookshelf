import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { AudioFileObject, ChapterObject, PodcastEpisodeExtraData } from '../json-types'
import { jsonText, sequelizeDate, uuid } from '../types'
import { podcasts } from './podcasts'

export const podcastEpisodes = sqliteTable(
  'podcastEpisodes',
  {
    id: uuid('id').primaryKey(),
    index: integer('index'),
    season: text('season'),
    episode: text('episode'),
    episodeType: text('episodeType'),
    title: text('title'),
    subtitle: text('subtitle'),
    description: text('description'),
    pubDate: text('pubDate'),
    enclosureURL: text('enclosureURL'),
    enclosureSize: integer('enclosureSize'),
    enclosureType: text('enclosureType'),
    publishedAt: sequelizeDate('publishedAt'),
    audioFile: jsonText<AudioFileObject>('audioFile'),
    chapters: jsonText<ChapterObject[]>('chapters'),
    extraData: jsonText<PodcastEpisodeExtraData>('extraData'),
    createdAt: sequelizeDate('createdAt').notNull(),
    updatedAt: sequelizeDate('updatedAt').notNull(),
    podcastId: uuid('podcastId').references(() => podcasts.id, { onDelete: 'cascade', onUpdate: 'cascade' })
  },
  (table) => [index('podcast_episodes_published_at').on(table.publishedAt), index('podcastEpisode_createdAt_podcastId').on(table.createdAt, table.podcastId)]
)
