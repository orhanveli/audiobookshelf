import { randomUUID } from 'node:crypto'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { and, asc, eq, or, sql } from 'drizzle-orm'
import { isAdminOrUp } from '../../auth/item-access'
import { canAccessLibrary, usersOfLibrary } from '../../auth/library-access'
import type { Db } from '../../db'
import { bookAuthors, bookSeries, books, collections, customMetadataProviders, libraries, libraryFolders, libraryItems, playbackSessions, podcastEpisodes, podcasts, type LibraryRow, type UserRow } from '../../db/schema'
import type { LibrarySettings } from '../../db/json-types'
import { cronValidate } from '../../lib/cron-validate'
import { logger } from '../../lib/logger'
import type { Plan3Ports, PortResult } from '../../ports'
import { libraryToOldJSON } from '../../serializers/library'
import type { ItemsArea } from '../../areas/items'
import type { FilterDataCache } from '../filter-data-cache'
import type { LibraryItemService } from '../library-items'
import type { LibraryService, LibraryWithFolders } from '../libraries'
import { decode } from '../queries/library-filters'

/** What this service needs of A2's `deps.areas.items`: removing items and the authors and series left empty (legacy `ApiRouter`). */
export type LibraryItemCleanup = Pick<ItemsArea, 'handleDeleteLibraryItem' | 'checkRemoveEmptySeries' | 'checkRemoveAuthorsWithNoBooks'>

type Json = Record<string, any>
export type WriteResult<T = unknown> = PortResult<T>
const bad = (message: string): WriteResult<never> => ({ ok: false, status: 400, message })
const INVALID_SCAN_CRON = 'Invalid request. Settings "autoScanCronExpression" must be a valid cron expression'
const forbidden: WriteResult<never> = { ok: false, status: 403 }

/** Legacy `Library.getDefaultLibrarySettingsForMediaType`. */
export function defaultLibrarySettings(mediaType: string): LibrarySettings {
  if (mediaType === 'podcast') {
    return { coverAspectRatio: 1, disableWatcher: false, autoScanCronExpression: null, podcastSearchRegion: 'us', markAsFinishedPercentComplete: null, markAsFinishedTimeRemaining: 10 }
  }
  return {
    coverAspectRatio: 1,
    disableWatcher: false,
    autoScanCronExpression: null,
    skipMatchingMediaWithAsin: false,
    skipMatchingMediaWithIsbn: false,
    audiobooksOnly: false,
    epubsAllowScriptedContent: false,
    hideSingleBookSeries: false,
    onlyShowLaterBooksInContinueSeries: false,
    metadataPrecedence: ['folderStructure', 'audioMetatags', 'nfoFile', 'txtFiles', 'opfFile', 'absMetadata'],
    markAsFinishedPercentComplete: null,
    markAsFinishedTimeRemaining: 10
  }
}

/** JS `isNaN(x)` as legacy writes it on request values (`isNaN('abc')`, `isNaN(null)` false, `isNaN({})` true). */
const isNaNLike = (v: unknown) => isNaN(v as number)

/** Legacy `LibraryController` writes: `create`, `update`, `delete`, `reorder`, `removeLibraryItemsWithIssues`, narrators, `scan`, metadata files, podcast titles. */
export class LibraryWritesService {
  private readonly db: Db
  private readonly libraries: LibraryService
  private readonly ports: Plan3Ports
  private readonly filterData: FilterDataCache
  private readonly libraryItems: LibraryItemService

  constructor({ db, libraries, ports, filterData, libraryItems }: { db: Db; libraries: LibraryService; ports: Plan3Ports; filterData: FilterDataCache; libraryItems: LibraryItemService }) {
    this.db = db
    this.libraries = libraries
    this.ports = ports
    this.filterData = filterData
    this.libraryItems = libraryItems
  }

  /** Legacy emits these to the users who can see the library only (`user.checkCanAccessLibrary?.(id)`). */
  private emitToLibraryUsers(event: string, library: LibraryWithFolders) {
    this.ports.realtime.emitter(event, libraryToOldJSON(library, library.folders), (u) => canAccessLibrary(u, library.id))
  }

  /** Legacy `POST /api/libraries`. */
  async create(user: UserRow, body: Json): Promise<WriteResult<ReturnType<typeof libraryToOldJSON>>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to create library`)
      return forbidden
    }
    if (!body.name || typeof body.name !== 'string') return bad('Invalid request. Name must be a string')
    if (
      !Array.isArray(body.folders) ||
      body.folders.some((f: any) => {
        // Old model uses fullPath and new model will use path. Support both for now
        const p = f?.fullPath || f?.path
        return !p || typeof p !== 'string'
      })
    ) {
      return bad('Invalid request. Folders must be a non-empty array of objects with path string')
    }
    for (const field of ['mediaType', 'icon', 'provider']) {
      if (body[field] && typeof body[field] !== 'string') return bad(`Invalid request. ${field} must be a string`)
    }
    if (body.settings && (typeof body.settings !== 'object' || Array.isArray(body.settings))) return bad('Invalid request. Settings must be an object')

    const mediaType: string = body.mediaType || 'book'
    const provider: string = body.provider || 'google'
    const settings: Json = defaultLibrarySettings(mediaType)

    if (body.settings) {
      for (const key in body.settings) {
        if (settings[key] === undefined) continue
        const value = body.settings[key]
        if (key === 'metadataPrecedence') {
          if (!Array.isArray(value)) return bad('Invalid request. Settings "metadataPrecedence" must be an array')
          settings[key] = [...value]
        } else if (key === 'autoScanCronExpression' || key === 'podcastSearchRegion') {
          if (!value) continue
          if (typeof value !== 'string') return bad(`Invalid request. Settings "${key}" must be a string`)
          if (key === 'autoScanCronExpression' && !cronValidate(value)) return bad(INVALID_SCAN_CRON)
          settings[key] = value
        } else if (key === 'markAsFinishedPercentComplete' || key === 'markAsFinishedTimeRemaining') {
          if (value !== null && isNaNLike(value)) return bad(`Invalid request. Setting "${key}" must be a number`)
          else if (key === 'markAsFinishedPercentComplete' && value !== null && (Number(value) < 0 || Number(value) > 100)) return bad(`Invalid request. Setting "${key}" must be between 0 and 100`)
          else if (key === 'markAsFinishedTimeRemaining' && value !== null && Number(value) < 0) return bad(`Invalid request. Setting "${key}" must be greater than or equal to 0`)
          settings[key] = value === null ? null : Number(value)
        } else {
          if (typeof value !== typeof settings[key]) return bad(`Invalid request. Setting "${key}" must be of type ${typeof settings[key]}`)
          settings[key] = value
        }
      }
    }

    if (provider.startsWith('custom-') && !(await this.customProviderExists(provider))) {
      logger.error(`[LibraryController] Custom metadata provider "${provider}" does not exist`)
      return bad('Invalid request. Custom metadata provider does not exist')
    }

    // Validate folder paths exist or can be created & resolve rel paths
    const folders: Array<Json & { path: string }> = (body.folders as Json[]).map((f) => ({ ...f, path: path.resolve(f.fullPath || f.path) }))
    for (const folder of folders) {
      try {
        await mkdir(folder.path, { recursive: true })
      } catch (error) {
        logger.error(`[LibraryController] Failed to ensure folder dir "${folder.path}"`, error)
        return bad(`Invalid request. Invalid folder directory "${folder.path}"`)
      }
    }

    const maxOrder = Number((await this.db.select({ n: sql<number | null>`max(${libraries.displayOrder})` }).from(libraries))[0]?.n)
    const displayOrder = (isNaN(maxOrder) ? 0 : maxOrder) + 1

    const now = new Date()
    const id = randomUUID()
    try {
      this.db.transaction(
        (tx) => {
          tx.insert(libraries).values({ id, name: body.name, displayOrder, icon: body.icon || 'database', mediaType, provider, settings, createdAt: now, updatedAt: now }).run()
          for (const f of folders) tx.insert(libraryFolders).values({ id: typeof f.id === 'string' && f.id ? f.id : randomUUID(), path: f.path, libraryId: id, createdAt: now, updatedAt: now }).run()
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      logger.error(`[LibraryController] Failed to create library "${body.name}"`, error)
      return { ok: false, status: 500, message: 'Failed to create library' }
    }

    const library = (await this.libraries.findByIdWithFolders(id))!
    // Legacy answers with the instance it just created, which never had a `lastScanVersion` (undefined: no key in the JSON), unlike a reloaded row (null).
    const json = libraryToOldJSON({ ...library, lastScanVersion: undefined as unknown as null }, library.folders)
    this.ports.realtime.emitter('library_added', json, (u) => canAccessLibrary(u, library.id))
    this.ports.watcher.addLibrary(library)
    return { ok: true, value: json }
  }

  private async customProviderExists(slug: string): Promise<boolean> {
    const providerId = slug.split('custom-')[1]
    if (!providerId) return false
    return (await this.db.$count(customMetadataProviders, eq(customMetadataProviders.id, providerId))) > 0
  }

  /** The items of a library (or folder) as legacy loads them for removal: media ids (episodes for a podcast library) and, for books, the author and series ids. */
  /** `withLinks` also loads the books' author and series ids (legacy's folder and issues queries do; its library delete does not). */
  private async itemsForRemoval(where: ReturnType<typeof and>, library: LibraryRow, withLinks = true) {
    const rows = await this.db.select({ id: libraryItems.id, mediaId: libraryItems.mediaId }).from(libraryItems).where(where).orderBy(sql`${libraryItems}.rowid`)
    const isPodcast = library.mediaType === 'podcast'
    const authorIds: string[] = []
    const seriesIds: string[] = []
    const items: Array<{ id: string; mediaItemIds: string[] }> = []
    for (const row of rows) {
      let mediaItemIds: string[] = []
      if (isPodcast) {
        mediaItemIds = (await this.db.select({ id: podcastEpisodes.id }).from(podcastEpisodes).where(eq(podcastEpisodes.podcastId, row.mediaId!))).map((e) => e.id)
      } else {
        mediaItemIds.push(row.mediaId!)
        if (!withLinks) {
          items.push({ id: row.id, mediaItemIds })
          continue
        }
        authorIds.push(...(await this.db.select({ id: bookAuthors.authorId }).from(bookAuthors).where(eq(bookAuthors.bookId, row.mediaId!))).map((a) => a.id!))
        seriesIds.push(...(await this.db.select({ id: bookSeries.seriesId }).from(bookSeries).where(eq(bookSeries.bookId, row.mediaId!))).map((s) => s.id!))
      }
      items.push({ id: row.id, mediaItemIds })
    }
    return { items, authorIds, seriesIds }
  }

  /** Legacy `PATCH /api/libraries/:id`. */
  async update(user: UserRow, library: LibraryWithFolders, body: Json, items: LibraryItemCleanup): Promise<WriteResult<ReturnType<typeof libraryToOldJSON>>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to update library`)
      return forbidden
    }

    const payload: Partial<Pick<LibraryRow, 'name' | 'provider' | 'mediaType' | 'icon' | 'displayOrder'>> & { settings?: LibrarySettings } = {}
    for (const key of ['name', 'provider', 'mediaType', 'icon'] as const) {
      if (!body[key]) continue
      if (typeof body[key] !== 'string') {
        logger.error(`[LibraryController] Invalid request. ${key} must be a string`)
        return bad(`Invalid request. ${key} must be a string`)
      }
      payload[key] = body[key]
    }
    if (body.displayOrder !== undefined) {
      if (isNaNLike(body.displayOrder)) {
        logger.error(`[LibraryController] Invalid request. displayOrder must be a number`)
        return bad('Invalid request. displayOrder must be a number')
      }
      payload.displayOrder = body.displayOrder
    }

    if (body.provider?.startsWith?.('custom-') && !(await this.customProviderExists(body.provider))) {
      logger.error(`[LibraryController] Custom metadata provider "${body.provider}" does not exist`)
      return bad('Custom metadata provider does not exist')
    }

    const defaults: Json = defaultLibrarySettings(library.mediaType!)
    const updatedSettings: Json = { ...(library.settings || defaults) }
    // In case new settings are added in the future, ensure all settings are present
    for (const key in defaults) if (updatedSettings[key] === undefined) updatedSettings[key] = defaults[key]

    let hasUpdates = false
    let hasUpdatedDisableWatcher = false
    let hasUpdatedScanCron = false
    if (body.settings) {
      for (const key in body.settings) {
        if (!Object.keys(defaults).includes(key)) continue
        const value = body.settings[key]
        const log = () => logger.debug(`[LibraryController] Library "${library.name}" updating setting "${key}" to "${updatedSettings[key]}"`)

        if (key === 'metadataPrecedence') {
          if (!Array.isArray(value)) {
            logger.error(`[LibraryController] Invalid request. Settings "metadataPrecedence" must be an array`)
            return bad('Invalid request. Settings "metadataPrecedence" must be an array')
          }
          if (JSON.stringify(value) !== JSON.stringify(updatedSettings[key])) {
            hasUpdates = true
            updatedSettings[key] = [...value]
            log()
          }
        } else if (key === 'autoScanCronExpression' || key === 'podcastSearchRegion') {
          if (value !== null && typeof value !== 'string') {
            logger.error(`[LibraryController] Invalid request. Settings "${key}" must be a string`)
            return bad(`Invalid request. Settings "${key}" must be a string`)
          }
          if (value !== updatedSettings[key]) {
            if (key === 'autoScanCronExpression' && value && !cronValidate(value)) {
              logger.error(`[LibraryController] ${INVALID_SCAN_CRON}`)
              return bad(INVALID_SCAN_CRON)
            }
            if (key === 'autoScanCronExpression') hasUpdatedScanCron = true
            hasUpdates = true
            updatedSettings[key] = value
            log()
          }
        } else if (key === 'markAsFinishedPercentComplete') {
          if (value !== null && isNaNLike(value)) {
            logger.error(`[LibraryController] Invalid request. Setting "${key}" must be a number`)
            return bad(`Invalid request. Setting "${key}" must be a number`)
          } else if (value !== null && (Number(value) < 0 || Number(value) > 100)) {
            logger.error(`[LibraryController] Invalid request. Setting "${key}" must be between 0 and 100`)
            return bad(`Invalid request. Setting "${key}" must be between 0 and 100`)
          }
          if (value !== updatedSettings[key]) {
            hasUpdates = true
            updatedSettings[key] = value === null ? null : Number(value)
            log()
          }
        } else if (key === 'markAsFinishedTimeRemaining') {
          if (value !== null && isNaNLike(value)) {
            logger.error(`[LibraryController] Invalid request. Setting "${key}" must be a number`)
            return bad(`Invalid request. Setting "${key}" must be a number`)
          } else if (value !== null && Number(value) < 0) {
            logger.error(`[LibraryController] Invalid request. Setting "${key}" must be greater than or equal to 0`)
            return bad(`Invalid request. Setting "${key}" must be greater than or equal to 0`)
          }
          if (value !== updatedSettings[key]) {
            hasUpdates = true
            updatedSettings[key] = value === null ? null : Number(value)
            log()
          }
        } else {
          if (typeof value !== typeof updatedSettings[key]) {
            logger.error(`[LibraryController] Invalid request. Setting "${key}" must be of type ${typeof updatedSettings[key]}`)
            return bad(`Invalid request. Setting "${key}" must be of type ${typeof updatedSettings[key]}`)
          }
          if (value !== updatedSettings[key]) {
            if (key === 'disableWatcher') hasUpdatedDisableWatcher = true
            hasUpdates = true
            updatedSettings[key] = value
            log()
          }
        }
      }
      if (hasUpdates) payload.settings = updatedSettings
    }

    let hasFolderUpdates = false
    let folders = library.folders
    if (Array.isArray(body.folders)) {
      const newFolderPaths: string[] = []
      const requested: Json[] = (body.folders as Json[]).map((f) => {
        if (!f.id) {
          f.path = path.resolve(f.fullPath || f.path)
          newFolderPaths.push(f.path)
        }
        return f
      })
      for (const folderPath of newFolderPaths) {
        if (!(await stat(folderPath).then(() => true, () => false))) {
          const created = await mkdir(folderPath, { recursive: true }).then(() => true, (error) => {
            logger.error(`[LibraryController] Failed to ensure folder dir "${folderPath}"`, error)
            return false
          })
          if (!created) {
            logger.error(`[LibraryController] Invalid folder directory "${folderPath}"`)
            return bad(`Invalid folder directory "${folderPath}"`)
          }
        }
        const now = new Date()
        await this.db.insert(libraryFolders).values({ id: randomUUID(), path: folderPath, libraryId: library.id, createdAt: now, updatedAt: now })
        logger.info(`[LibraryController] Created folder "${folderPath}" for library "${library.name}"`)
        hasFolderUpdates = true
      }

      for (const folder of library.folders) {
        if (requested.some((f) => f.id === folder.id)) continue
        const { items: toRemove, authorIds, seriesIds } = await this.itemsForRemoval(eq(libraryItems.libraryFolderId, folder.id), library)
        logger.info(`[LibraryController] Removed folder "${folder.path}" from library "${library.name}" with ${toRemove.length} library items`)
        for (const item of toRemove) {
          logger.info(`[LibraryController] Removing library item "${item.id}" from folder "${folder.path}"`)
          await items.handleDeleteLibraryItem(item.id, item.mediaItemIds, library.id)
        }
        if (authorIds.length) await items.checkRemoveAuthorsWithNoBooks(authorIds)
        if (seriesIds.length) await items.checkRemoveEmptySeries(seriesIds)
        await this.db.delete(libraryFolders).where(eq(libraryFolders.id, folder.id))
        hasFolderUpdates = true
      }
    }

    let updated: LibraryRow = library
    if (Object.keys(payload).length) {
      // Sequelize `set` + `changed()`: only an attribute whose value differs counts, and only then is the row (and `updatedAt`) written.
      const changedKeys = (Object.keys(payload) as Array<keyof typeof payload>).filter((k) => k === 'settings' || payload[k] !== library[k])
      if (changedKeys.length) {
        logger.debug(`[LibraryController] Updated library "${library.name}" with changed keys ${changedKeys}`)
        hasUpdates = true
        updated = { ...library, ...payload, updatedAt: new Date() } as LibraryRow
        await this.db.update(libraries).set({ ...payload, updatedAt: updated.updatedAt } as Partial<LibraryRow>).where(eq(libraries.id, library.id))
      }
    }
    let result: LibraryWithFolders = { ...updated, folders }

    if (hasUpdatedScanCron) {
      logger.debug(`[LibraryController] Updated library "${library.name}" auto scan cron`)
      this.ports.cron.updateLibraryScanCron(result)
    }

    if (hasFolderUpdates || hasUpdatedDisableWatcher) {
      folders = await this.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, library.id))
      result = { ...result, folders }
      this.ports.watcher.updateLibrary(result)
      hasUpdates = true
    }

    if (hasUpdates) {
      this.emitToLibraryUsers('library_updated', result)
      await this.filterData.resetLibraryIssuesFilterData(library.id)
    }
    return { ok: true, value: libraryToOldJSON(result, result.folders) }
  }

  /** Legacy `DELETE /api/libraries/:id`. */
  async delete(user: UserRow, library: LibraryWithFolders, items: LibraryItemCleanup): Promise<WriteResult<ReturnType<typeof libraryToOldJSON>>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to delete library`)
      return forbidden
    }

    this.ports.watcher.removeLibrary(library)

    const removedCollections = await this.db.delete(collections).where(eq(collections.libraryId, library.id)).returning({ id: collections.id })
    if (removedCollections.length) logger.info(`[Server] Removed ${removedCollections.length} collections for library "${library.name}"`)

    const { items: toRemove } = await this.itemsForRemoval(eq(libraryItems.libraryId, library.id), library, false)
    logger.info(`[LibraryController] Removing ${toRemove.length} library items in library "${library.name}"`)
    for (const item of toRemove) {
      logger.info(`[LibraryController] Removing library item "${item.id}" from library "${library.name}"`)
      await items.handleDeleteLibraryItem(item.id, item.mediaItemIds, library.id)
    }

    const sessions = await this.db.update(playbackSessions).set({ libraryId: null, updatedAt: new Date() }).where(eq(playbackSessions.libraryId, library.id)).returning({ id: playbackSessions.id })
    logger.info(`[LibraryController] Updated ${sessions.length} playback sessions to remove library id`)

    const libraryJson = libraryToOldJSON(library, library.folders)
    await this.db.delete(libraries).where(eq(libraries.id, library.id))
    await this.resetDisplayOrder()

    this.ports.realtime.emitter('library_removed', libraryJson, usersOfLibrary(library.id))
    this.filterData.removeLibrary(library.id)
    return { ok: true, value: libraryJson }
  }

  /** Legacy `Library.resetDisplayOrder`: sequential from 1 after a removal. */
  private async resetDisplayOrder() {
    const all = await this.db.select().from(libraries).orderBy(asc(libraries.displayOrder))
    for (let i = 0; i < all.length; i++) {
      const lib = all[i]!
      if (lib.displayOrder === i + 1) continue
      logger.debug(`[Library] Updating display order of library from ${lib.displayOrder} to ${i + 1}`)
      try {
        await this.db.update(libraries).set({ displayOrder: i + 1, updatedAt: new Date() }).where(eq(libraries.id, lib.id))
      } catch (error) {
        logger.error(`[Library] Failed to update library display order to ${i + 1}`, error)
      }
    }
  }

  /** Legacy `POST /api/libraries/order`. */
  async reorder(user: UserRow, body: unknown): Promise<WriteResult<{ libraries: Array<ReturnType<typeof libraryToOldJSON>> }>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to reorder libraries`)
      return forbidden
    }
    const all = await this.libraries.getAllWithFolders()
    if (!Array.isArray(body) || body.some((o) => typeof o?.id !== 'string' || typeof o?.newOrder !== 'number')) return bad('Invalid request. Request body must be an array of objects')

    let hasUpdates = false
    for (const order of body as Array<{ id: string; newOrder: number }>) {
      const library = all.find((lib) => lib.id === order.id)
      if (!library) {
        logger.error(`[LibraryController] Invalid library not found in reorder ${order.id}`)
        return bad(`Library not found with id ${order.id}`)
      }
      if (library.displayOrder === order.newOrder) continue
      library.displayOrder = order.newOrder
      library.updatedAt = new Date()
      await this.db.update(libraries).set({ displayOrder: order.newOrder, updatedAt: library.updatedAt }).where(eq(libraries.id, library.id))
      hasUpdates = true
    }
    if (hasUpdates) {
      all.sort((a, b) => a.displayOrder! - b.displayOrder!)
      logger.debug(`[LibraryController] Updated library display orders`)
    } else {
      logger.debug(`[LibraryController] Library orders were up to date`)
    }
    return { ok: true, value: { libraries: all.map((lib) => libraryToOldJSON(lib, lib.folders)) } }
  }

  /** Legacy `DELETE /api/libraries/:id/issues`: removes the missing and invalid items. Resolves `false` for a non-admin. */
  async removeLibraryItemsWithIssues(user: UserRow, library: LibraryWithFolders, items: LibraryItemCleanup): Promise<boolean> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to delete library items missing or invalid`)
      return false
    }
    const { items: toRemove, authorIds, seriesIds } = await this.itemsForRemoval(and(eq(libraryItems.libraryId, library.id), or(eq(libraryItems.isMissing, true), eq(libraryItems.isInvalid, true))), library)
    if (!toRemove.length) {
      logger.warn(`[LibraryController] No library items have issues`)
      return true
    }
    logger.info(`[LibraryController] Removing ${toRemove.length} items with issues`)
    for (const item of toRemove) {
      logger.info(`[LibraryController] Removing library item "${item.id}" with issue`)
      await items.handleDeleteLibraryItem(item.id, item.mediaItemIds, library.id)
    }
    if (authorIds.length) await items.checkRemoveAuthorsWithNoBooks(authorIds)
    if (seriesIds.length) await items.checkRemoveEmptySeries(seriesIds)

    // Set numIssues to 0 for library filter data
    const data = this.filterData.get(library.id)
    if (data) data.numIssues = 0
    return true
  }

  /** The books of a library that carry `narrator`, as item ids (legacy `libraryItemFilters.getAllLibraryItemsWithNarrators`). */
  private async itemIdsWithNarrator(libraryId: string, narrator: string): Promise<string[]> {
    const rows = await this.db
      .select({ itemId: libraryItems.id })
      .from(books)
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.libraryId, libraryId)))
      .where(sql`(SELECT count(*) FROM json_each(${books.narrators}) WHERE json_valid(${books.narrators}) AND json_each.value IN (${narrator})) >= 1`)
      .orderBy(sql`${books}.rowid`)
    return rows.map((r) => r.itemId)
  }

  private async changeNarrator(libraryId: string, narrator: string, change: (narrators: string[]) => string[]): Promise<{ updated: number }> {
    const itemIds = await this.itemIdsWithNarrator(libraryId, narrator)
    for (const itemId of itemIds) {
      const [row] = await this.db.select({ mediaId: libraryItems.mediaId }).from(libraryItems).where(eq(libraryItems.id, itemId))
      const [book] = await this.db.select({ narrators: books.narrators }).from(books).where(eq(books.id, row!.mediaId!))
      const next = change(book!.narrators ?? [])
      // Sequelize `update` writes nothing (and keeps `updatedAt`) when the list is deep-equal to the stored one; the item still counts as updated.
      if (JSON.stringify(next) !== JSON.stringify(book!.narrators ?? [])) await this.db.update(books).set({ narrators: next, updatedAt: new Date() }).where(eq(books.id, row!.mediaId!))
    }
    if (itemIds.length) this.ports.realtime.libraryItemsEmitter('items_updated', await this.libraryItems.findAllExpandedWhere({ ids: itemIds }))
    return { updated: itemIds.length }
  }

  /** Legacy `PATCH /api/libraries/:id/narrators/:narratorId` (the id is the base64 name). */
  async updateNarrator(user: UserRow, library: LibraryWithFolders, narratorId: string, body: Json): Promise<WriteResult<{ updated: number }>> {
    if (!user.permissions?.update || !user.isActive) {
      logger.error(`[LibraryController] Unauthorized user "${user.username}" attempted to update narrator`)
      return forbidden
    }
    const narrator = decode(narratorId) as string // a malformed id is null here and in legacy: nothing matches
    const updatedName = body.name
    if (!updatedName) return bad('Invalid request payload. Name not specified.')

    this.filterData.replaceNarratorInFilterData(library.id, narrator, updatedName)
    return {
      ok: true,
      value: await this.changeNarrator(library.id, narrator, (narrators) => {
        const kept = narrators.filter((n) => n !== narrator)
        if (!kept.includes(updatedName)) kept.push(updatedName)
        return kept
      })
    }
  }

  /** Legacy `DELETE /api/libraries/:id/narrators/:narratorId`. */
  async removeNarrator(user: UserRow, library: LibraryWithFolders, narratorId: string): Promise<WriteResult<{ updated: number }>> {
    if (!user.permissions?.update || !user.isActive) {
      logger.error(`[LibraryController] Unauthorized user "${user.username}" attempted to remove narrator`)
      return forbidden
    }
    const narrator = decode(narratorId) as string // a malformed id is null here and in legacy: nothing matches
    this.filterData.removeNarratorFromFilterData(library.id, narrator)
    return { ok: true, value: await this.changeNarrator(library.id, narrator, (narrators) => narrators.filter((n) => n !== narrator)) }
  }

  /** Legacy `POST /api/libraries/:id/scan` after the 200 was sent: the scan, then the issue count and a log line. */
  async scan(library: LibraryWithFolders, force: boolean): Promise<void> {
    await this.ports.scan.scan(library, force)
    await this.filterData.resetLibraryIssuesFilterData(library.id)
    logger.info('[LibraryController] Scan complete')
  }

  /** Legacy `POST /api/libraries/:id/remove-metadata`. `found` only when no file was there to remove. */
  async removeAllMetadataFiles(user: UserRow, library: LibraryWithFolders, ext: unknown): Promise<WriteResult<{ found: number; removed?: number }>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to remove all metadata files`)
      return forbidden
    }
    const metadataFilename = `metadata.${ext === 'abs' ? 'abs' : 'json'}`
    const found = await this.db
      .select({ libraryFiles: libraryItems.libraryFiles })
      .from(libraryItems)
      .where(and(eq(libraryItems.libraryId, library.id), sql`(SELECT count(*) FROM json_each(${libraryItems.libraryFiles}) WHERE json_valid(${libraryItems.libraryFiles}) AND json_extract(json_each.value, '$.metadata.filename') = ${metadataFilename}) >= 1`))
    if (!found.length) {
      logger.info(`[LibraryController] No ${metadataFilename} files found to remove`)
      return { ok: true, value: { found: 0 } }
    }
    logger.info(`[LibraryController] Found ${found.length} ${metadataFilename} files to remove`)
    let removed = 0
    for (const item of found) {
      const filePath = item.libraryFiles?.find((lf) => lf.metadata.filename === metadataFilename)?.metadata.path
      if (!filePath) continue
      logger.debug(`[LibraryController] Removing file "${filePath}"`)
      // legacy `fileUtils.removeFile` (fs-extra remove): recursive, no error for a missing path
      if (await rm(filePath, { recursive: true, force: true }).then(() => true, (error) => (logger.error(`[fileUtils] Failed remove file "${filePath}"`, error), false))) removed++
    }
    return { ok: true, value: { found: found.length, removed } }
  }

  /** Legacy `GET /api/libraries/:id/podcast-titles`. */
  async getPodcastTitles(user: UserRow, library: LibraryWithFolders): Promise<WriteResult<{ podcasts: Array<{ title: string | null; itunesId: string | null; libraryItemId: string; libraryId: string | null }> }>> {
    if (!isAdminOrUp(user)) {
      logger.error(`[LibraryController] Non-admin user "${user.username}" attempted to get podcast titles`)
      return forbidden
    }
    const rows = await this.db
      .select({ title: podcasts.title, itunesId: podcasts.itunesId, libraryItemId: libraryItems.id, libraryId: libraryItems.libraryId })
      .from(podcasts)
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.libraryId, library.id)))
      .orderBy(sql`${podcasts}.rowid`)
    return { ok: true, value: { podcasts: rows } }
  }
}
