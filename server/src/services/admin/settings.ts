import { eq } from 'drizzle-orm'
import type { Db } from '../../db'
import { books, podcasts, series } from '../../db/schema'
import { logger } from '../../lib/logger'
import { getTitleIgnorePrefix } from '../../lib/sorting'
import type { Plan3Ports } from '../../ports'
import { PATCHABLE_SETTINGS_KEYS, type SettingsService } from '../settings'

/** Legacy `MiscController.updateServerSettings` and `updateSortingPrefixes` (the writes; the route checks the request). */
export class AdminSettingsService {
  private readonly db: Db
  private readonly settings: SettingsService
  private readonly ports: Plan3Ports

  constructor({ db, settings, ports }: { db: Db; settings: SettingsService; ports: Plan3Ports }) {
    this.db = db
    this.settings = settings
    this.ports = ports
  }

  /** The patchable keys of a `PATCH /api/settings` body, the rest dropped (legacy's `filteredUpdate`). */
  patchableOf(body: Record<string, unknown>): Record<string, unknown> {
    const filtered: Record<string, unknown> = {}
    for (const key in body) if (PATCHABLE_SETTINGS_KEYS.has(key)) filtered[key] = body[key]
    return filtered
  }

  /**
   * Applies and saves `filtered` when anything changed. Legacy then reschedules the backup cron whenever `backupSchedule` was
   * sent, even unchanged, as long as some key changed.
   */
  async updateServerSettings(filtered: Record<string, unknown>): Promise<void> {
    if (!this.settings.update(filtered)) return
    await this.settings.save()
    if (filtered.backupSchedule !== undefined) this.ports.cron.updateBackupCronSchedule()
  }

  /**
   * Saves the new prefixes, then rewrites `titleIgnorePrefix` of books and podcasts and `nameIgnorePrefix` of series where it
   * changed. Legacy's `bulkCreate(..., { updateOnDuplicate: ['titleIgnorePrefix'] })` sets only that column (no `updatedAt`);
   * the DB triggers copy a title change onto `libraryItems`. Answers the number of rows updated.
   */
  async updateSortingPrefixes(sortingPrefixes: string[]): Promise<number> {
    logger.debug(`[MiscController] Updating sorting prefixes ${sortingPrefixes.join(', ')}`)
    this.settings.serverSettings.sortingPrefixes = sortingPrefixes
    await this.settings.save()

    const changed = <R extends { id: string }>(rows: R[], name: (r: R) => string | null, current: (r: R) => string | null) =>
      rows.flatMap((r) => {
        const value = getTitleIgnorePrefix(name(r), sortingPrefixes)
        return value !== current(r) ? [{ id: r.id, value }] : []
      })

    const bookChanges = changed(
      await this.db.select({ id: books.id, title: books.title, prefixed: books.titleIgnorePrefix }).from(books),
      (b) => b.title,
      (b) => b.prefixed
    )
    const podcastChanges = changed(
      await this.db.select({ id: podcasts.id, title: podcasts.title, prefixed: podcasts.titleIgnorePrefix }).from(podcasts),
      (p) => p.title,
      (p) => p.prefixed
    )
    const seriesChanges = changed(
      await this.db.select({ id: series.id, name: series.name, prefixed: series.nameIgnorePrefix }).from(series),
      (s) => s.name,
      (s) => s.prefixed
    )

    this.db.transaction(
      (tx) => {
        if (bookChanges.length) logger.info(`[MiscController] Updating titleIgnorePrefix on ${bookChanges.length} books`)
        for (const { id, value } of bookChanges) tx.update(books).set({ titleIgnorePrefix: value }).where(eq(books.id, id)).run()
        if (podcastChanges.length) logger.info(`[MiscController] Updating titleIgnorePrefix on ${podcastChanges.length} podcasts`)
        for (const { id, value } of podcastChanges) tx.update(podcasts).set({ titleIgnorePrefix: value }).where(eq(podcasts.id, id)).run()
        if (seriesChanges.length) logger.info(`[MiscController] Updating nameIgnorePrefix on ${seriesChanges.length} series`)
        for (const { id, value } of seriesChanges) tx.update(series).set({ nameIgnorePrefix: value }).where(eq(series.id, id)).run()
      },
      { behavior: 'immediate' }
    )
    return bookChanges.length + podcastChanges.length + seriesChanges.length
  }
}
