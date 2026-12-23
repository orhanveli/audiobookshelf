import { eq } from 'drizzle-orm'
import { mkdir } from 'node:fs/promises'
import { libraryItems, type LibraryFolderRow } from '../db/schema'
import { logger } from '../lib/logger'
import { getPodcastFeed } from '../lib/podcast-feed'
import { untilAborted } from '../lib/until-aborted'
import { removeEmptyCreatedDirectories, sanitizeFilename } from '../lib/upload-path'
import type { TaskString } from '../ports'
import type { PortContext } from '../ports/context'
import { getFileTimestampsWithIno } from '../scanner/file-utils'

const LOG = '[PodcastManager] createPodcastsFromFeedUrls:'

/** The rows of a podcast just created. */
interface CreatedPodcast {
  libraryItemId: string
  image: string | null
}

/**
 * Legacy `PodcastManager.createPodcastsFromFeedUrls`: a podcast for each feed, one after the other. A feed that fails gets its own failed
 * task and the next one goes on. An abort leaves a hanging request behind, starts no other feed and emits nothing but the finished task.
 */
export async function importPodcastsFromFeedUrls(ctx: PortContext, urls: string[], folder: LibraryFolderRow, autoDownloadEpisodes: boolean, signal: AbortSignal): Promise<void> {
  const { tasks } = ctx.ports()
  const task = tasks.createAndAddTask(
    'opml-import',
    { text: 'OPML import', key: 'MessageTaskOpmlImport' },
    { text: `Creating podcasts from ${urls.length} RSS feeds`, key: 'MessageTaskOpmlImportDescription', subs: [urls.length] },
    true
  )
  let added = 0
  logger.info(`${LOG} Importing ${urls.length} RSS feeds to folder "${folder.path}"`)
  for (const url of urls) {
    if (signal.aborted) break
    try {
      const created = await createPodcast(ctx, url, folder, autoDownloadEpisodes, signal)
      if (!created) continue
      added++
      await announcePodcast(ctx, created, autoDownloadEpisodes, signal)
    } catch (error) {
      logger.error(`${LOG} Failed to import "${url}"`, error)
    }
  }
  task.setFinished({ text: `Added ${added} podcasts`, key: 'MessageTaskOpmlImportFinished', subs: [added] })
  tasks.taskFinished(task)
  logger.info(`${LOG} Finished OPML import. Created ${added} podcasts out of ${urls.length} RSS feed URLs`)
}

/** The feed's podcast folder and rows, or null: it failed (logged, with a failed task) or the import was aborted. */
async function createPodcast(ctx: PortContext, url: string, folder: LibraryFolderRow, autoDownloadEpisodes: boolean, signal: AbortSignal): Promise<CreatedPodcast | null> {
  const fail = (description: TaskString, error: TaskString): null => {
    ctx.ports().tasks.createAndEmitFailedTask('opml-import-feed', { text: 'OPML import feed', key: 'MessageTaskOpmlImportFeed' }, description, error)
    return null
  }

  const feed = await untilAborted(getPodcastFeed(url, ctx.config), signal)
  if (signal.aborted) return null
  if (!feed?.episodes) {
    logger.error(`${LOG} Failed to get podcast feed for "${url}"`)
    // Every user sees tasks, and the URL of a private feed often holds a token (porting/podcasts.md)
    const host = URL.parse(url)?.host ?? ''
    return fail({ text: `Importing RSS feed "${host}"`, key: 'MessageTaskOpmlImportFeedDescription', subs: [host] }, { text: 'Failed to get podcast feed', key: 'MessageTaskOpmlImportFeedFailed' })
  }

  const { metadata } = feed
  const title = typeof metadata.title === 'string' ? metadata.title : ''
  const failPodcast = (text: string, key = 'MessageTaskOpmlImportFeedPodcastFailed') => fail({ text: `Creating podcast "${title}"`, key: 'MessageTaskOpmlImportFeedPodcastDescription', subs: [title] }, { text, key })
  const folderName = sanitizeFilename(title)
  if (!folderName) {
    // The podcast's folder would be the library folder itself
    logger.error(`${LOG} Podcast title "${title}" gives no folder name`)
    return failPodcast('Failed to create podcast folder')
  }

  const path = `${folder.path}/${folderName}`
  const alreadyExists = () => !!ctx.db.select({ id: libraryItems.id }).from(libraryItems).where(eq(libraryItems.path, path)).get()
  const failExisting = () => {
    logger.error(`${LOG} Podcast already exists at path "${path}"`)
    return failPodcast('Podcast already exists at path', 'MessageTaskOpmlImportFeedPodcastExists')
  }
  let createdFolder: string | null = null
  try {
    if (alreadyExists()) return failExisting()
    try {
      createdFolder = (await mkdir(path, { recursive: true })) ?? null
    } catch (error) {
      logger.error(`[PodcastManager] Failed to ensure podcast dir "${path}"`, error)
      logger.error(`${LOG} Failed to create podcast folder at "${path}"`)
      return failPodcast('Failed to create podcast folder')
    }
    const folderStats = await getFileTimestampsWithIno(path)
    if (signal.aborted) {
      await removeEmptyCreatedDirectories(path, createdFolder)
      return null
    }
    // Again, with no await before the insert: another import may have added it meanwhile, and uses the folder
    if (alreadyExists()) return failExisting()

    const media = {
      autoDownloadEpisodes,
      metadata: {
        title,
        author: metadata.author,
        description: metadata.description,
        releaseDate: '',
        genres: [...metadata.categories],
        feedUrl: metadata.feedUrl,
        imageUrl: metadata.image,
        itunesPageUrl: '',
        itunesId: '',
        itunesArtistId: '',
        language: '',
        // Legacy drops it, which shows the podcast to users without access to explicit content (porting/podcasts.md)
        explicit: /^\s*(yes|true)\s*$/i.test(String(metadata.explicit))
      }
    }
    return { libraryItemId: ctx.deps().areas.podcasts.create.insertPodcast(media, folder, path, folderName, folderStats), image: metadata.image }
  } catch (error) {
    logger.error(`${LOG} Failed to create podcast library item for "${title}"`, error)
    await removeEmptyCreatedDirectories(path, createdFolder)
    return failPodcast('Failed to create podcast library item')
  }
}

/** The cover, `item_added` and the auto download cron of a podcast whose rows are written. */
async function announcePodcast(ctx: PortContext, { libraryItemId, image }: CreatedPodcast, autoDownloadEpisodes: boolean, signal: AbortSignal): Promise<void> {
  const { items, podcasts } = ctx.deps().areas
  const item = await podcasts.create.getCreatedItem(libraryItemId)
  if (typeof image === 'string' && image.startsWith('http')) {
    try {
      // Podcast cover will always go into library item folder
      const result = await items.uploadCoverFromUrl(item, image, true, signal)
      if ('cover' in result) await podcasts.create.addCoverFile(item, result.cover, '[PodcastManager]')
      else if (!signal.aborted) logger.error(`[PodcastManager] Download cover error from "${image}": ${result.error}`)
    } catch (error) {
      logger.error(`[PodcastManager] Download cover error from "${image}"`, error)
    }
  }
  if (signal.aborted) return

  const { cron, realtime } = ctx.ports()
  realtime.libraryItemEmitter('item_added', item)
  // Turn on podcast auto download cron if not already on
  if (autoDownloadEpisodes) cron.checkUpdatePodcastCron(item)
}
