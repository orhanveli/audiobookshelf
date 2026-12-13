import { customType, text } from 'drizzle-orm/sqlite-core'

// Column types that read and write the same values as the legacy Sequelize models,
// so the legacy app can still open a database this server has written to.

export const uuid = (name: string) => text(name)

// Sequelize (sqlite) writes `YYYY-MM-DD HH:MM:SS.SSS +00:00`, always UTC.
const DATE_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(Z|[+-]\d{2}:?\d{2})?$/i

export function formatSequelizeDate(date: Date): string {
  // Sequelize formats through moment, which writes an Invalid Date as the text 'Invalid date' (typeValidation is off).
  if (Number.isNaN(date.valueOf())) return 'Invalid date'
  return date.toISOString().replace('T', ' ').replace('Z', ' +00:00')
}

export function parseSequelizeDate(value: string | number): Date {
  if (typeof value === 'number') return new Date(value)
  const match = DATE_RE.exec(value.trim())
  // Legacy returns an Invalid Date for unparseable text instead of throwing; so do we.
  if (!match) return new Date(Number.NaN)
  const [, day, time, zone] = match
  // Sequelize's sqlite DATE.parse appends its timezone (+00:00) when the text has no offset.
  const offset = !zone ? 'Z' : zone.toUpperCase() === 'Z' ? 'Z' : zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`
  return new Date(`${day}T${time}${offset}`)
}

export const sequelizeDate = customType<{ data: Date; driverData: string }>({
  dataType: () => 'DATETIME',
  toDriver: formatSequelizeDate,
  fromDriver: (value: string | number) => parseSequelizeDate(value)
})

/** Sequelize BOOLEAN.parse (_sanitize, also run on `set`/`create`): unwrap a 1-byte blob, map 'true'/'false' and 1/0, return anything else unchanged. */
export function parseSequelizeBool(value: unknown): unknown {
  if (value instanceof Uint8Array && value.length === 1) value = value[0]
  if (typeof value === 'string') return value === 'true' ? true : value === 'false' ? false : value
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : value
  return value
}

// `data` is typed `boolean`, but any value Sequelize's sanitizer leaves ('yes', 2, '[object Object]', ...) is stored and read
// back as is, exactly like legacy.
// Writes what Sequelize 6.35.2 writes for a BOOLEAN on SQLite: it sanitizes first ('true'/'false' and a 1-byte Buffer become
// booleans), then a boolean as 1/0, a Date as its epoch ms, a longer Buffer as a blob, any other object or array as its
// '[object Object]' text, and any other value as itself (the column's affinity turns '0'/'1' into integers) (P2-R33).
export const sequelizeBool = customType<{ data: boolean; driverData: number | string | Uint8Array }>({
  dataType: () => 'TINYINT(1)',
  toDriver: (input: unknown) => {
    const value = parseSequelizeBool(input)
    if (typeof value === 'boolean') return Number(value)
    if (value instanceof Date) return value.getTime()
    if (value instanceof Uint8Array) return value
    return typeof value === 'object' && value !== null ? '[object Object]' : (value as number | string)
  },
  fromDriver: (value: unknown) => parseSequelizeBool(value) as boolean
})

// JSON columns are declared JSON, which SQLite gives NUMERIC affinity: a stored `123` comes back
// as an integer, not text. Older rows can also hold bare numbers/booleans, so only strings are parsed.
export const jsonText = <T = unknown>(name: string) =>
  customType<{ data: T; driverData: string }>({
    dataType: () => 'JSON',
    toDriver: (value) => JSON.stringify(value),
    fromDriver: (value: unknown) => (typeof value === 'string' ? (JSON.parse(value) as T) : (value as T))
  })(name)
