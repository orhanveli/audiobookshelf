import { and, eq, isNull } from 'drizzle-orm'
import type { Db } from '../../db'
import type { DeviceExtraData } from '../../db/json-types'
import { devices } from '../../db/schema'
import { stripAllTags } from '../../lib/sanitize'
import { oldDevice, type DeviceInfoJson } from '../../serializers/playback-session'
import { SERVER_VERSION } from '../../version'
import type { ClientInfo } from '../tokens'
import UAParser from '../../lib/ua-parser.cjs'

// Legacy `objects/DeviceInfo.js` and the `Device` model's old-object helpers (`models/Device.js`).

const KEYS = ['id', 'userId', 'deviceId', 'ipAddress', 'browserName', 'browserVersion', 'osName', 'osVersion', 'deviceType', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName'] as const
type Key = (typeof KEYS)[number]
/** A `DeviceInfo` instance: every key, `null` when unset. */
export type DeviceInfoFields = Record<Key, string | null>
const STRING_FIELDS: ReadonlySet<string> = new Set(['deviceId', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName'])

/** `new DeviceInfo(deviceInfo)`: known keys that are not undefined, the string fields through `stripAllTags`. */
export function constructDeviceInfo(source: Record<string, unknown> | null | undefined): DeviceInfoFields {
  const fields = Object.fromEntries(KEYS.map((k) => [k, null])) as DeviceInfoFields
  for (const key in source ?? {}) {
    if (source![key] !== undefined && key in fields) fields[key as Key] = (STRING_FIELDS.has(key) ? stripAllTags(source![key]) : source![key]) as string | null
  }
  return fields
}

/** `DeviceInfo.toJSON()`: null and undefined values are dropped. */
export function deviceInfoToJSON(fields: DeviceInfoFields): DeviceInfoJson {
  const json: Record<string, string> = {}
  for (const key of KEYS) if (fields[key] !== null && fields[key] !== undefined) json[key] = fields[key]
  return json as DeviceInfoJson
}

/** `DeviceInfo.deviceDescription` (logs and the `user_item_progress_updated` payload); a dropped key reads as `null`, as on the instance. */
export function deviceDescription(info: DeviceInfoJson | DeviceInfoFields | null | undefined): string {
  if (!info) return 'No Device Info'
  const f = (k: Key) => info[k] ?? null
  if (f('model')) {
    // Set from mobile apps
    if (f('sdkVersion')) return `${f('model')} SDK ${f('sdkVersion')} / v${f('clientVersion')}`
    return `${f('model')} / v${f('clientVersion')}`
  }
  return `${f('osName')} ${f('osVersion')} / ${f('browserName')}`
}

/** `DeviceInfo.setData(ip, ua, clientDeviceInfo, serverVersion, userId)`. */
function setData(ip: string | null, userAgent: string | undefined, client: Record<string, unknown> | undefined, userId: string | null): DeviceInfoFields {
  const ua = UAParser(userAgent)
  const d = constructDeviceInfo(null)
  d.id = crypto.randomUUID()
  d.userId = userId
  d.deviceId = (client?.deviceId as string) || d.id
  d.ipAddress = ip || null
  d.browserName = ua?.browser.name || null
  d.browserVersion = ua?.browser.version || null
  d.osName = ua?.os.name || null
  d.osVersion = ua?.os.version || null
  d.deviceType = ua?.device.type || null
  d.clientVersion = stripAllTags(client?.clientVersion) || SERVER_VERSION
  d.manufacturer = stripAllTags(client?.manufacturer) || null
  d.model = stripAllTags(client?.model) || null
  d.sdkVersion = typeof client?.sdkVersion === 'number' ? client.sdkVersion.toString() : stripAllTags(client?.sdkVersion) || null
  d.clientName = stripAllTags(client?.clientName) || null
  if (d.sdkVersion) {
    if (!d.clientName) d.clientName = 'Abs Android'
    d.deviceName = `${d.manufacturer || 'Unknown'} ${d.model || ''}`
  } else if (d.model) {
    if (!d.clientName) d.clientName = 'Abs iOS'
    d.deviceName = `${d.manufacturer || 'Unknown'} ${d.model || ''}`
  } else if (d.osName && d.browserName) {
    if (!d.clientName) d.clientName = 'Abs Web'
    d.deviceName = `${d.osName} ${d.osVersion || 'N/A'} ${d.browserName}`
  } else if (!d.clientName) {
    d.clientName = 'Unknown'
  }
  // `getTempDeviceId` is unreachable: deviceId falls back to the new id above.
  return d
}

/** `DeviceInfo.update(deviceInfo)`: copy changed values (not `id`, `deviceId`), clear values the new info lacks; true when anything changed. */
function updateDeviceInfo(existing: DeviceInfoFields, incoming: DeviceInfoFields): boolean {
  const next = deviceInfoToJSON(incoming)
  const current = deviceInfoToJSON(existing)
  let hasUpdates = false
  for (const key in next) {
    if (key === 'id' || key === 'deviceId') continue
    if (next[key as Key] !== current[key as Key]) {
      existing[key as Key] = next[key as Key]!
      hasUpdates = true
    }
  }
  for (const key in current) {
    if (key === 'id' || key === 'deviceId') continue
    if (current[key as Key] && !next[key as Key]) {
      existing[key as Key] = null
      hasUpdates = true
    }
  }
  return hasUpdates
}

/** `Device.getFromOld(oldDeviceInfo)`: the row values (extraData holds only the values that are set). */
function deviceRowFromOld(d: DeviceInfoFields) {
  const extraData: DeviceExtraData = {}
  if (d.manufacturer) extraData.manufacturer = d.manufacturer
  if (d.model) extraData.model = d.model
  if (d.osName) extraData.osName = d.osName
  if (d.osVersion) extraData.osVersion = d.osVersion
  if (d.browserName) extraData.browserName = d.browserName
  return {
    id: d.id!,
    deviceId: d.deviceId,
    clientName: d.clientName || null,
    clientVersion: d.clientVersion || null,
    ipAddress: d.ipAddress,
    deviceName: d.deviceName || null,
    deviceVersion: d.sdkVersion || d.browserVersion || null,
    userId: d.userId,
    extraData
  }
}

/**
 * Legacy `PlaybackSessionManager.getDeviceInfo(req, clientDeviceInfo)`: the caller's stored device with that `deviceId` (updated
 * when the request differs), or a new device row. Returns the `DeviceInfo` (all keys) the session keeps.
 */
export async function getDeviceInfo(db: Db, client: ClientInfo, clientDeviceInfo: Record<string, unknown> | undefined, userId: string | null): Promise<DeviceInfoFields> {
  const deviceInfo = setData(client.ip, client.userAgent, clientDeviceInfo, userId)

  if (clientDeviceInfo?.deviceId) {
    // Scoped to the caller (P2-R22): legacy finds any user's device and `update` re-owns it (deviations row).
    const owner = userId === null ? isNull(devices.userId) : eq(devices.userId, userId)
    const [row] = await db.select().from(devices).where(and(eq(devices.deviceId, clientDeviceInfo.deviceId as string), owner)).limit(1)
    if (row) {
      const existing = constructDeviceInfo(oldDevice(row))
      if (updateDeviceInfo(existing, deviceInfo)) {
        await db.update(devices).set({ ...deviceRowFromOld(existing), updatedAt: new Date() }).where(eq(devices.id, existing.id!))
      }
      return existing
    }
  }

  const now = new Date()
  await db.insert(devices).values({ ...deviceRowFromOld(deviceInfo), createdAt: now, updatedAt: now })
  return deviceInfo
}
