import type { EmailSettings } from '../../db/json-types'
import { logger } from '../../lib/logger'
import type { SettingsService } from '../settings'

type Payload = Record<string, any>

/** Legacy `isNullOrNaN` (`utils/index.js:53`). */
const isNullOrNaN = (n: unknown) => n === null || Number.isNaN(Number(n))

/** Legacy `areEquivalent` (`utils/areEquivalent.js`) for JSON values: `===`, both NaN, or arrays/objects equal key by key (key order ignored). */
function areEquivalent(a: any, b: any): boolean {
  if (a === b) return true
  if (!a !== !b) return false
  if (typeof a !== typeof b) return false
  if (typeof a === 'number') return Number.isNaN(a) && Number.isNaN(b)
  if (typeof a !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => areEquivalent(v, b[i]))
  const [ka, kb] = [Object.keys(a).sort(), Object.keys(b).sort()]
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && areEquivalent(a[k], b[k]))
}

/** Legacy `copyValue` (`utils/index.js:151`): a deep copy in which `''` and `undefined` become null. */
function copyValue(val: any): any {
  if (val === undefined || val === '') return null
  if (!val || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(copyValue)
  return Object.fromEntries(Object.keys(val).map((k) => [k, copyValue(val[k])]))
}

const AVAILABILITY = ['adminOrUp', 'userOrUp', 'guestOrUp', 'specificUsers']
const KEYS = ['host', 'port', 'secure', 'rejectUnauthorized', 'user', 'pass', 'testAddress', 'fromAddress', 'ereaderDevices'] as const

/** Legacy `EmailSettings` writes (`EmailController`). The settings hold the SMTP password: never log them. */
export class EmailsService {
  constructor(private readonly deps: { settings: SettingsService }) {}

  get(): Promise<EmailSettings> {
    return this.deps.settings.getEmailSettings()
  }

  /**
   * Legacy `EmailSettings.update(payload)` then `Database.updateSetting` when something changed. `payload` is changed in
   * place as legacy does. Answers the settings and whether they changed; null where legacy throws: an `ereaderDevices`
   * entry that is null (`device.name`); nothing is saved then.
   */
  async update(payload: Payload): Promise<{ settings: EmailSettings; updated: boolean } | null> {
    const s = await this.get()
    if (payload.port !== undefined) payload.port = isNullOrNaN(payload.port) ? 465 : Number(payload.port)
    if (payload.secure !== undefined) payload.secure = !!payload.secure
    if (payload.rejectUnauthorized !== undefined) payload.rejectUnauthorized = !!payload.rejectUnauthorized
    if (payload.ereaderDevices !== undefined && !Array.isArray(payload.ereaderDevices)) payload.ereaderDevices = undefined
    if (payload.ereaderDevices?.length) {
      if (payload.ereaderDevices.some((d: unknown) => d === null || d === undefined)) return null
      payload.ereaderDevices = payload.ereaderDevices
        .map((device: any) => {
          if (!device.name || !device.email) {
            logger.error(`[EmailSettings] Update ereader device is invalid`, device)
            return null
          }
          if (!device.availabilityOption || !AVAILABILITY.includes(device.availabilityOption)) device.availabilityOption = 'adminOrUp'
          if (device.availabilityOption === 'specificUsers' && !device.users?.length) device.availabilityOption = 'adminOrUp'
          if (device.availabilityOption !== 'specificUsers' && device.users?.length) device.users = []
          return device
        })
        .filter((d: unknown) => d)
    }
    let updated = false
    const current = s as unknown as Payload
    for (const key of KEYS) {
      if (payload[key] !== undefined && !areEquivalent(payload[key], current[key])) {
        current[key] = copyValue(payload[key])
        updated = true
      }
    }
    if (updated) await this.deps.settings.saveEmailSettings(s)
    return { settings: s, updated }
  }
}
