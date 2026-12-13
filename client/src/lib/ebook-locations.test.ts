import { describe, expect, it, vi } from 'vitest'
import { checkSaveLocations, loadLocations, MAX_LOCATIONS_BYTES } from './ebook-locations'

const entry = (lastAccessed: number, locations: string) => JSON.stringify({ lastAccessed, locations })

describe('ebook locations cache', () => {
  it('evicts the oldest lastAccessed entries until the new locations fit under 3 MB', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // Each ~1 MB (UTF-16: 2 bytes per char), three of them fill most of the cap
    const big = 'x'.repeat(480_000)
    localStorage.setItem('ebookLocations-old', entry(1, big))
    localStorage.setItem('ebookLocations-mid', entry(2, big))
    localStorage.setItem('ebookLocations-new', entry(3, big))
    localStorage.setItem('unrelated', 'kept')

    checkSaveLocations('item1', 'y'.repeat(480_000))

    expect(localStorage.getItem('ebookLocations-old')).toBeNull()
    expect(localStorage.getItem('ebookLocations-mid')).not.toBeNull()
    expect(localStorage.getItem('ebookLocations-new')).not.toBeNull()
    expect(localStorage.getItem('unrelated')).toBe('kept')
    expect(JSON.parse(localStorage.getItem('ebookLocations-item1')!).locations).toHaveLength(480_000)
  })

  it('does not store locations larger than the cap on their own', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    checkSaveLocations('item1', 'y'.repeat(MAX_LOCATIONS_BYTES / 2))
    expect(localStorage.getItem('ebookLocations-item1')).toBeNull()
  })

  it('drops unparsable entries while measuring', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    localStorage.setItem('ebookLocations-bad', '{nope')
    checkSaveLocations('item1', 'abc')
    expect(localStorage.getItem('ebookLocations-bad')).toBeNull()
  })

  it('loadLocations returns the saved string and refreshes lastAccessed; removes an invalid object', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem('ebookLocations-a', entry(1, 'locs'))
    expect(loadLocations('a')).toBe('locs')
    expect(JSON.parse(localStorage.getItem('ebookLocations-a')!).lastAccessed).toBeGreaterThan(1)

    localStorage.setItem('ebookLocations-b', JSON.stringify({ lastAccessed: 1 }))
    expect(loadLocations('b')).toBeNull()
    expect(localStorage.getItem('ebookLocations-b')).toBeNull()
    expect(loadLocations('missing')).toBeNull()
  })
})
