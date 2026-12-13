// Legacy `EpubReader.vue` epub cfi locations cache: localStorage `ebookLocations-<itemId>` = `{ lastAccessed, locations }`,
// all entries together capped at 3 MB (UTF-16 size), oldest `lastAccessed` evicted first.

export const MAX_LOCATIONS_BYTES = 3000000
const PREFIX = 'ebookLocations-'

interface StoredLocations {
  key: string
  size: number
  lastAccessed: number
}

const keyFor = (itemId: string) => PREFIX + itemId

function getAllEbookLocationData(): { locations: StoredLocations[]; totalSize: number } {
  const locations: StoredLocations[] = []
  let totalSize = 0
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(PREFIX))
  for (const key of keys) {
    const raw = localStorage.getItem(key) ?? ''
    try {
      const parsed = JSON.parse(raw) as { lastAccessed?: number; locations?: string }
      if (!parsed.locations) throw new Error('Invalid locations object')
      const size = (raw.length + key.length) * 2
      locations.push({ key, size, lastAccessed: parsed.lastAccessed ?? 0 })
      totalSize += size
    } catch (error) {
      console.error('Failed to parse ebook locations', key, error)
      localStorage.removeItem(key)
    }
  }
  locations.sort((a, b) => a.lastAccessed - b.lastAccessed)
  return { locations, totalSize }
}

function saveLocations(itemId: string, locations: string): void {
  localStorage.setItem(keyFor(itemId), JSON.stringify({ lastAccessed: Date.now(), locations }))
}

/** Legacy `checkSaveLocations`: evicts the oldest entries until the new one fits, then stores it. */
export function checkSaveLocations(itemId: string, locations: string): void {
  const newLocationsSize = JSON.stringify({ lastAccessed: Date.now(), locations }).length * 2
  if (newLocationsSize > MAX_LOCATIONS_BYTES) {
    console.error('Epub locations are too large to store. Size =', newLocationsSize)
    return
  }

  const data = getAllEbookLocationData()
  let availableSpace = MAX_LOCATIONS_BYTES - data.totalSize
  while (availableSpace < newLocationsSize && data.locations.length) {
    const oldest = data.locations.shift()!
    console.log(`Removing cached locations for epub "${oldest.key}" taking up ${oldest.size} bytes`)
    availableSpace += oldest.size
    localStorage.removeItem(oldest.key)
  }
  saveLocations(itemId, locations)
}

/** Legacy `loadLocations`: the saved locations string (refreshing `lastAccessed`), or `null`; an invalid entry is removed. */
export function loadLocations(itemId: string): string | null {
  const raw = localStorage.getItem(keyFor(itemId))
  if (!raw) return null
  let parsed: { locations?: string } | null = null
  try {
    parsed = JSON.parse(raw) as { locations?: string }
  } catch {
    // Legacy threw out of `JSON.parse` here; an unparsable entry is treated like an invalid one.
  }
  if (!parsed?.locations) {
    console.error('Invalid epub locations stored', keyFor(itemId))
    localStorage.removeItem(keyFor(itemId))
    return null
  }
  saveLocations(itemId, parsed.locations)
  return parsed.locations
}
