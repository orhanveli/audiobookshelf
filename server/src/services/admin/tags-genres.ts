import { eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { books, libraryItems, podcasts } from '../../db/schema'
import { logger } from '../../lib/logger'
import type { Plan3Ports } from '../../ports'
import type { FilterDataCache } from '../filter-data-cache'
import { isPodcastMedia, type LibraryItemExpanded, type LibraryItemService } from '../library-items'

type Field = 'tags' | 'genres'
const WORD = { tags: 'tag', genres: 'genre' } as const

const UNSUPPORTED = Symbol('unsupported')

/**
 * A name as legacy's Sequelize replacement puts it in `IN (:values)`: a scalar as is, a one-element array as its element in
 * parentheses. Any other array (a row value, or `()`) or a plain object makes the query throw.
 */
function sqlValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 1 ? sqlValue(value[0]) : UNSUPPORTED
  return typeof value === 'object' && value !== null ? UNSUPPORTED : value
}

/** The `IN (...)` list for `names`, or null where legacy's query throws. */
function sqlList(names: unknown[]): unknown[] | null {
  const list = names.map(sqlValue)
  return list.includes(UNSUPPORTED) ? null : list
}

/** Legacy `MiscController` tag and genre routes (`getAllTags` ... `deleteGenre`) and `libraryItemFilters.getAllLibraryItemsWith{Tags,Genres}`. */
export class TagsGenresService {
  private readonly db: Db
  private readonly libraryItems: LibraryItemService
  private readonly filterData: FilterDataCache
  private readonly ports: Plan3Ports

  constructor({ db, libraryItems, filterData, ports }: { db: Db; libraryItems: LibraryItemService; filterData: FilterDataCache; ports: Plan3Ports }) {
    this.db = db
    this.libraryItems = libraryItems
    this.filterData = filterData
    this.ports = ports
  }

  /**
   * Every tag of books, then podcasts, first-seen order, sorted case-insensitively. Null where legacy's sort throws: a
   * non-string tag (a rename to a number stores one) has no `toLowerCase` once two or more tags are compared, so a lone
   * non-string tag comes back as is.
   */
  async getAllTags(): Promise<unknown[] | null> {
    const tags = await this.allValues('tags')
    try {
      return tags.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    } catch {
      return null
    }
  }

  /** Every genre of books, then podcasts, first-seen order (legacy does not sort genres). */
  getAllGenres(): Promise<string[]> {
    return this.allValues('genres')
  }

  /**
   * The names come from the request body as they are (legacy does not check their type). Null where legacy's query throws
   * (`sqlList`); nothing has changed then.
   */
  async renameTag(tag: unknown, newTag: unknown): Promise<{ tagMerged: boolean; numItemsUpdated: number } | null> {
    if (!sqlList([tag, newTag])) return null
    this.filterData.replaceTagInFilterData(tag as string, newTag as string)
    const { merged, numItemsUpdated } = await this.rename('tags', tag, newTag)
    return { tagMerged: merged, numItemsUpdated }
  }

  async renameGenre(genre: unknown, newGenre: unknown): Promise<{ genreMerged: boolean; numItemsUpdated: number } | null> {
    if (!sqlList([genre, newGenre])) return null
    this.filterData.replaceGenreInFilterData(genre as string, newGenre as string)
    const { merged, numItemsUpdated } = await this.rename('genres', genre, newGenre)
    return { genreMerged: merged, numItemsUpdated }
  }

  /** Answers the number of items updated. */
  async deleteTag(tag: string): Promise<number> {
    const items = await this.itemsWith('tags', [tag])
    this.filterData.removeTagFromFilterData(tag)
    return this.remove('tags', tag, items)
  }

  async deleteGenre(genre: string): Promise<number> {
    this.filterData.removeGenreFromFilterData(genre)
    return this.remove('genres', genre, await this.itemsWith('genres', [genre]))
  }

  private async allValues(field: Field): Promise<string[]> {
    const values: string[] = []
    for (const table of [books, podcasts]) {
      const rows = await this.db
        .select({ list: table[field] })
        .from(table)
        .where(sql`json_array_length(${table[field]}) > 0`)
      for (const { list } of rows) for (const value of list ?? []) if (!values.includes(value)) values.push(value)
    }
    return values
  }

  /** Legacy `getAllLibraryItemsWith{Tags,Genres}(values)`: the books' items (author, then series link order), then the podcasts'. */
  private async itemsWith(field: Field, names: unknown[]): Promise<LibraryItemExpanded[]> {
    const values = sqlList(names)!
    const items: LibraryItemExpanded[] = []
    for (const table of [books, podcasts]) {
      const column = table[field]
      const rows = await this.db
        .select({ id: libraryItems.id })
        .from(table)
        .innerJoin(libraryItems, eq(libraryItems.mediaId, table.id))
        .where(
          sql`(SELECT count(*) FROM json_each(${column}) WHERE json_valid(${column}) AND json_each.value IN (${sql.join(
            values.map((v) => sql`${v}`),
            sql`, `
          )})) >= 1`
        )
      if (rows.length) items.push(...(await this.libraryItems.findAllExpandedWhere({ ids: rows.map((r) => r.id) })))
    }
    return items
  }

  private async rename(field: Field, from: unknown, to: unknown): Promise<{ merged: boolean; numItemsUpdated: number }> {
    let merged = false
    let numItemsUpdated = 0
    for (const item of await this.itemsWith(field, [from, to])) {
      const list: unknown[] = item.media[field] ?? []
      if (list.includes(to)) merged = true // the new name already exists, so this is a merge
      if (!list.includes(from)) continue
      const next = list.filter((v) => v !== from)
      if (!next.includes(to)) next.push(to)
      logger.debug(`[MiscController] Rename ${WORD[field]} "${from}" to "${to}" for item "${item.media.title}"`)
      await this.save(item, field, next as string[]) // legacy stores a non-string name as given
      numItemsUpdated++
    }
    return { merged, numItemsUpdated }
  }

  private async remove(field: Field, value: string, items: LibraryItemExpanded[]): Promise<number> {
    for (const item of items) {
      logger.debug(`[MiscController] Remove ${WORD[field]} "${value}" from item "${item.media.title}"`)
      await this.save(
        item,
        field,
        (item.media[field] ?? []).filter((v) => v !== value)
      )
    }
    return items.length
  }

  /** Legacy `media.update({ [field] })` (stamps the media row's `updatedAt`), `saveMetadataFile()`, then `item_updated`. */
  private async save(item: LibraryItemExpanded, field: Field, list: string[]): Promise<void> {
    const updatedAt = new Date()
    const table = isPodcastMedia(item.media) ? podcasts : books
    await this.db
      .update(table)
      .set({ [field]: list, updatedAt })
      .where(eq(table.id, item.media.id))
    Object.assign(item.media, { [field]: list, updatedAt })
    await this.libraryItems.saveMetadataFile(item)
    this.ports.realtime.libraryItemEmitter('item_updated', item)
  }
}
