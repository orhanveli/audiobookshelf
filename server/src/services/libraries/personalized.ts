import type { Db } from '../../db'
import type { UserRow } from '../../db/schema'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { libraryItemToOldJSONMinified } from '../../serializers/library-item'
import { isPodcastMedia } from '../library-items'
import type { LibraryWithFolders } from '../libraries'
import type { SettingsService } from '../settings'
import type { ShareRegistry } from '../share-registry'
import { getNewestAuthors } from '../queries/author-filters'
import { getContinueSeriesLibraryItems, getDiscoverLibraryItems, getFilteredLibraryItems, type FilteredLibraryItem } from '../queries/library-items-book-filters'
import { getFilteredPodcastEpisodes, getFilteredPodcastLibraryItems, type EpisodeItem } from '../queries/library-items-podcast-filters'
import { userPermissionBookWhere } from '../permission-filters'
import { getSeriesMostRecentlyAdded } from '../queries/series-filters'
import type { AuthedUser } from '../tokens'

type Json = Record<string, any>

/** Legacy `libraryItemModel.getPersonalizedShelves` and the `libraryFilters` loaders behind it (`GET /libraries/:id/personalized`). */
export class PersonalizedService {
  private readonly db: Db
  private readonly settings: SettingsService
  private readonly shares: ShareRegistry

  constructor({ db, settings, shares }: { db: Db; settings: SettingsService; shares: ShareRegistry }) {
    this.db = db
    this.settings = settings
    this.shares = shares
  }

  /** Legacy `li.toOldJSONMinified()` plus what each shelf hangs on it; a podcast's episodes are never loaded here (`numEpisodes` 0, `size` 0). */
  private minified(li: FilteredLibraryItem | EpisodeItem, extras: { share?: boolean; size?: boolean; numEpisodesIncomplete?: boolean } = {}): Json {
    const bare = isPodcastMedia(li.media) ? { ...li, media: { ...li.media, podcastEpisodes: [] } } : li
    const json: Json = libraryItemToOldJSONMinified(bare)
    if ('recentEpisode' in li) json.recentEpisode = li.recentEpisode
    if (li.rssFeed) json.rssFeed = feedToOldJSONMinified(li.rssFeed)
    if (extras.size && li.size && !json.media.size) json.media.size = li.size
    if (extras.numEpisodesIncomplete && li.numEpisodesIncomplete) json.numEpisodesIncomplete = li.numEpisodesIncomplete
    if (extras.share) {
      const share = this.shares.findByMediaItemId(li.mediaId!)
      if (share) json.mediaItemShare = share
    }
    return json
  }

  async getPersonalizedShelves(library: LibraryWithFolders, user: AuthedUser, include: string[], limit: number): Promise<unknown[]> {
    const { db } = this
    const settings = { sortingIgnorePrefix: this.settings.serverSettings.sortingIgnorePrefix }
    const isBook = library.mediaType === 'book'
    const isPodcast = library.mediaType === 'podcast'
    const share = (user.type === 'admin' || user.type === 'root') && include.includes('share')
    const shelves: unknown[] = []
    const audioOrEbook = (items: Json[], ids: { readonly audio: readonly [string, string, string]; readonly ebook: readonly [string, string, string] }, total: number, audioType: string) => {
      const ebookOnly = items.filter((li) => li.media.ebookFormat && !li.media.numTracks)
      const audio = items.filter((li) => li.media.numTracks || li.mediaType === 'podcast')
      if (audio.length) shelves.push({ id: ids.audio[0], label: ids.audio[1], labelStringKey: ids.audio[2], type: audioType, entities: audio, total })
      if (ebookOnly.length) shelves.push({ id: ids.ebook[0], label: ids.ebook[1], labelStringKey: ids.ebook[2], type: 'book', entities: ebookOnly, total })
    }
    const progressShelf = async (value: 'in-progress' | 'finished', home: boolean) => {
      if (isBook) {
        const { libraryItems, count } = await getFilteredLibraryItems(db, library.id, user, 'progress', value, 'progress', true, false, include, limit, 0, home, settings)
        return { items: libraryItems.map((li) => this.minified(li, { share })), count }
      }
      const { libraryItems, count } = await getFilteredPodcastEpisodes(db, library.id, user, 'progress', value, 'progress', true, limit, 0, home)
      return { items: libraryItems.map((li) => this.minified(li)), count }
    }
    const recentlyAdded = async () => {
      if (isBook) {
        const { libraryItems, count } = await getFilteredLibraryItems(db, library.id, user, 'recent', null, 'addedAt', true, false, include, limit, 0, false, settings)
        return { items: libraryItems.map((li) => this.minified(li, { share, size: true })), count }
      }
      const { libraryItems, count } = await getFilteredPodcastLibraryItems(db, library.id, user, 'recent', null, 'addedAt', true, include, limit, 0, settings)
      return { items: libraryItems.map((li) => this.minified(li, { size: true, numEpisodesIncomplete: true })), count }
    }
    const pushRecentlyAdded = async () => {
      const recent = await recentlyAdded()
      if (recent.items.length) shelves.push({ id: 'recently-added', label: 'Recently Added', labelStringKey: 'LabelRecentlyAdded', type: library.mediaType, entities: recent.items, total: recent.count })
    }
    const CONTINUE = { audio: ['continue-listening', 'Continue Listening', 'LabelContinueListening'], ebook: ['continue-reading', 'Continue Reading', 'LabelContinueReading'] } as const
    const AGAIN = { audio: ['listen-again', 'Listen Again', 'LabelListenAgain'], ebook: ['read-again', 'Read Again', 'LabelReadAgain'] } as const

    // "Continue Listening" / "Continue Reading"
    const inProgress = await progressShelf('in-progress', true)
    if (inProgress.items.length) audioOrEbook(inProgress.items, CONTINUE, inProgress.count, isPodcast ? 'episode' : 'book')

    if (isBook) {
      const continueSeries = await getContinueSeriesLibraryItems(db, library, user, include, limit, 0)
      const mostRecentSeries = await getSeriesMostRecentlyAdded(db, library, user, include, 5)
      const discover = await getDiscoverLibraryItems(db, library.id, user, include, limit)
      const finished = await progressShelf('finished', false)
      const newestAuthors = await getNewestAuthors(db, library.id, userPermissionBookWhere(user), limit)
      // `getLibraryItemsMostRecentlyAdded` runs second in legacy's Promise.all but its shelf comes after "Continue Series".
      const recent = await recentlyAdded()

      if (continueSeries.libraryItems.length) {
        const entities = continueSeries.libraryItems.map((li) => {
          const json = this.minified(li)
          if (li.series) json.media.metadata.series = li.series
          return json
        })
        shelves.push({ id: 'continue-series', label: 'Continue Series', labelStringKey: 'LabelContinueSeries', type: 'book', entities, total: continueSeries.count })
      }
      if (recent.items.length) shelves.push({ id: 'recently-added', label: 'Recently Added', labelStringKey: 'LabelRecentlyAdded', type: library.mediaType, entities: recent.items, total: recent.count })
      if (mostRecentSeries.series.length) shelves.push({ id: 'recent-series', label: 'Recent Series', labelStringKey: 'LabelRecentSeries', type: 'series', entities: mostRecentSeries.series, total: mostRecentSeries.count })
      if (discover.libraryItems.length) shelves.push({ id: 'discover', label: 'Discover', labelStringKey: 'LabelDiscover', type: library.mediaType, entities: discover.libraryItems.map((li) => this.minified(li)), total: discover.count })
      if (finished.items.length) audioOrEbook(finished.items, AGAIN, finished.count, 'book')
      if (newestAuthors.authors.length) shelves.push({ id: 'newest-authors', label: 'Newest Authors', labelStringKey: 'LabelNewestAuthors', type: 'authors', entities: newestAuthors.authors, total: newestAuthors.count })
    } else if (isPodcast) {
      const newest = await getFilteredPodcastEpisodes(db, library.id, user, 'recent', null, 'createdAt', true, limit, 0)
      if (newest.libraryItems.length) shelves.push({ id: 'newest-episodes', label: 'Newest Episodes', labelStringKey: 'LabelNewestEpisodes', type: 'episode', entities: newest.libraryItems.map((li) => this.minified(li)), total: newest.count })
      await pushRecentlyAdded()
      const finished = await progressShelf('finished', false)
      if (finished.items.length) audioOrEbook(finished.items, AGAIN, finished.count, 'episode')
    }
    return shelves
  }
}
