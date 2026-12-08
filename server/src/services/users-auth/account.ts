import { and, eq } from 'drizzle-orm'
import type { Db } from '../../db'
import type { EreaderDevice } from '../../db/json-types'
import { series, sessions, users, type UserRow } from '../../db/schema'
import { hashPassword, verifyPassword } from '../../auth/password'
import { areEquivalent, copyValue } from '../../lib/equivalence'
import { logger } from '../../lib/logger'
import { canUseDevice } from '../../serializers/user'
import type { SettingsService } from '../settings'

/** Legacy `utils.isUUID` (uuid 8.3.2 `validate`): versions 1-5 and the nil UUID. */
const UUID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000)$/i
export const isUUID = (str: unknown): boolean => !!str && typeof str === 'string' && UUID_RE.test(str)

const AVAILABILITY = ['adminOrUp', 'userOrUp', 'guestOrUp', 'specificUsers']

/** Legacy `MeController` writes on the request's user row, its auth sessions and the e-reader devices. */
export class AccountService {
  constructor(private readonly deps: { db: Db; settings: SettingsService }) {}

  /** Legacy `deleteSession` after its guest and UUID checks: false when the user has no session with that id. */
  deleteSession(user: UserRow, id: string): boolean {
    const { db } = this.deps
    const deleted = db.transaction((tx) => tx.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, user.id))).returning({ id: sessions.id }).all(), { behavior: 'immediate' })
    if (!deleted.length) return false
    logger.info(`[MeController] User ${user.username} deleted auth session ${id}`)
    return true
  }

  /** Legacy `LocalAuthStrategy.changePassword`. Never logs either password. */
  async changePassword(user: UserRow, password: string | null, newPassword: string | null): Promise<{ error: string } | { success: true }> {
    if (user.type !== 'root' && !newPassword) return { error: 'Invalid new password - Only root can have an empty password' }
    // Legacy `comparePassword`: no stored hash matches an empty password for root only.
    const compare = (user.type === 'root' || !!user.pash) && (await verifyPassword(password ?? '', user.pash))
    if (!compare) return { error: 'Invalid password' }
    const pash = newPassword ? await hashPassword(newPassword) : ''
    user.pash = pash
    user.updatedAt = new Date()
    this.deps.db.transaction((tx) => tx.update(users).set({ pash, updatedAt: user.updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
    logger.info(`[LocalAuth] User "${user.username}" changed password`)
    return { success: true }
  }

  seriesExists(id: string): boolean {
    return !!this.deps.db.select({ id: series.id }).from(series).where(eq(series.id, id)).get()
  }

  /** Legacy `addSeriesToHideFromContinueListening` / `removeSeriesFromHideFromContinueListening`: true when the list changed. */
  setSeriesHidden(user: UserRow, seriesId: string, hidden: boolean): boolean {
    if (!user.extraData) user.extraData = {}
    const list = user.extraData.seriesHideFromContinueListening || []
    if (list.includes(seriesId) === hidden) return false
    user.extraData.seriesHideFromContinueListening = hidden ? [...list, seriesId] : list.filter((sid) => sid !== seriesId)
    user.updatedAt = new Date()
    this.deps.db.transaction((tx) => tx.update(users).set({ extraData: user.extraData, updatedAt: user.updatedAt }).where(eq(users.id, user.id)).run(), { behavior: 'immediate' })
    return true
  }

  /**
   * Legacy `updateUserEReaderDevices` after its permission check: replaces the devices only `user` can use with `body`. Answers
   * the 400 text, or the devices `user` can use now; `changed` says whether the settings row was written.
   */
  async updateEReaderDevices(user: UserRow, body: unknown): Promise<{ error: string } | { ereaderDevices: EreaderDevice[]; changed: boolean }> {
    const userDevices = (body as { ereaderDevices?: unknown } | null)?.ereaderDevices
    if (!userDevices || !Array.isArray(userDevices)) return { error: 'Invalid payload. ereaderDevices array required' }
    for (const device of userDevices as Array<Record<string, any>>) {
      if (!device?.name || !device.email) return { error: 'Invalid payload. ereaderDevices array items must have name and email' }
      if (device.availabilityOption !== 'specificUsers' || device.users?.length !== 1 || device.users[0] !== user.id) {
        return { error: 'Invalid payload. ereaderDevices array items must have availabilityOption "specificUsers" and only the current user' }
      }
    }
    const settings = await this.deps.settings.getEmailSettings()
    const otherDevices = settings.ereaderDevices.filter((device) => !canUseDevice(device, user) || device.users?.length !== 1)
    const ereaderDevices = [...otherDevices, ...(userDevices as EreaderDevice[])]
    const names = new Set<string>()
    if (ereaderDevices.some((d) => names.size === names.add(d.name).size)) return { error: 'Invalid payload. Duplicate "name" field found.' }

    // Legacy `EmailSettings.update({ ereaderDevices })`: normalise each device, then copy the list if it differs.
    const normalised = ereaderDevices.length
      ? ereaderDevices
          .map((device) => {
            if (!device.name || !device.email) {
              logger.error('[EmailSettings] Update ereader device is invalid', device)
              return null
            }
            if (!device.availabilityOption || !AVAILABILITY.includes(device.availabilityOption)) device.availabilityOption = 'adminOrUp'
            if (device.availabilityOption === 'specificUsers' && !device.users?.length) device.availabilityOption = 'adminOrUp'
            if (device.availabilityOption !== 'specificUsers' && device.users?.length) device.users = []
            return device
          })
          .filter((d): d is EreaderDevice => !!d)
      : ereaderDevices
    const changed = !areEquivalent(normalised, settings.ereaderDevices)
    if (changed) {
      settings.ereaderDevices = copyValue(normalised) as EreaderDevice[]
      await this.deps.settings.saveEmailSettings(settings)
    }
    return { ereaderDevices: settings.ereaderDevices.filter((d) => canUseDevice(d, user)), changed }
  }
}
