import { describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CacheManager } from '../../src/services/cache-manager'
import { CoverService } from '../../src/services/items/covers'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

async function setup() {
  const metadataPath = mkdtempSync(join(tmpdir(), 'abs-covers-'))
  const source = join(metadataPath, 'source.jpg')
  writeFileSync(source, 'img')
  const calls: Array<[string, string, number, number | null | undefined]> = []
  const cache = new CacheManager({
    metadataPath,
    getCoverPath: async (id) => (id === ID ? source : null),
    getAuthorImagePath: async () => null,
    resize: async (input, output, width, height) => {
      calls.push([input, output, width, height])
      writeFileSync(output, 'resized')
      return true
    }
  })
  await cache.ensureCachePaths()
  return { cache, calls, source }
}

describe('CacheManager covers', () => {
  test('cache file is <id>_<w>[x<h>].<format> in <METADATA>/cache/covers, webp at 400 by default', async () => {
    const { cache } = await setup()
    expect(await cache.handleCoverCache(ID, {})).toEqual({ path: join(cache.coverCachePath, `${ID}_400.webp`), contentType: 'image/webp' })
    expect(await cache.handleCoverCache(ID, { format: 'jpeg', width: 100, height: 50 })).toEqual({ path: join(cache.coverCachePath, `${ID}_100x50.jpeg`), contentType: 'image/jpeg' })
  })

  test('two identical requests resize once', async () => {
    const { cache, calls, source } = await setup()
    await cache.handleCoverCache(ID, { format: 'png', width: 120 })
    await cache.handleCoverCache(ID, { format: 'png', width: 120 })
    expect(calls).toEqual([[source, join(cache.coverCachePath, `${ID}_120.png`), 120, null]])
  })

  test('400 for a bad format, id or dimension; 404 without a cover', async () => {
    const { cache } = await setup()
    expect(await cache.handleCoverCache(ID, { format: 'gif' })).toEqual({ status: 400 })
    expect(await cache.handleCoverCache('nope', {})).toEqual({ status: 400 })
    expect(await cache.handleCoverCache(ID, { width: 1.5 })).toEqual({ status: 400 })
    expect(await cache.handleCoverCache(OTHER, {})).toEqual({ status: 404 })
  })

  test('purgeCoverCache removes only the files starting with the id', async () => {
    const { cache } = await setup()
    for (const name of [`${ID}_400.webp`, `${ID}_100x50.jpeg`, `${OTHER}_400.webp`]) writeFileSync(join(cache.coverCachePath, name), 'x')
    await cache.purgeCoverCache(ID)
    expect(readdirSync(cache.coverCachePath)).toEqual([`${OTHER}_400.webp`])
  })

  test('purgeAll empties the cache and recreates its folders', async () => {
    const { cache } = await setup()
    writeFileSync(join(cache.coverCachePath, `${ID}_400.webp`), 'x')
    await cache.purgeAll()
    expect(readdirSync(cache.coverCachePath)).toEqual([])
    expect(existsSync(cache.itemCachePath)).toBe(true)
  })
})

describe('CoverService.uploadCoverFromUrl', () => {
  const JPG = join(import.meta.dir, '../../../contract/fixtures/media/books/Author Two/Book Solo/cover.jpg')

  function coverService(storeCoverWithItem: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'abs-cover-url-'))
    const metadataPath = join(root, 'metadata')
    const itemPath = join(root, 'item')
    mkdirSync(itemPath)
    const purged: string[] = []
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath, ssrf: {} as never },
      settings: { serverSettings: { storeCoverWithItem } as never },
      cache: { purgeCoverCache: async (id: string) => void purged.push(id) },
      ports: {} as never
    })
    // The download itself is `downloadImageFile`'s (SSRF-guarded); here it writes a real jpg
    spyOn(covers, 'downloadImageFile').mockImplementation(async (_url, path) => void copyFileSync(JPG, path))
    return { covers, metadataPath, itemPath, purged }
  }

  test('without force the cover goes to <METADATA>/items/<id> when storeCoverWithItem is off', async () => {
    const { covers, metadataPath, itemPath } = coverService(false)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: false }, 'http://x/c.jpg')
    expect(result).toEqual({ cover: join(metadataPath, 'items', ID, 'cover.jpg') })
    expect(readdirSync(itemPath)).toEqual([])
  })

  test('forceLibraryItemFolder puts the cover in the item folder although storeCoverWithItem is off (legacy create)', async () => {
    const { covers, itemPath, purged } = coverService(false)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: false }, 'http://x/c.jpg', true)
    expect(result).toEqual({ cover: join(itemPath, 'cover.jpg') })
    expect(existsSync(join(itemPath, 'cover.jpg'))).toBe(true)
    expect(purged).toEqual([ID])
  })

  test('without force a single-file item never uses its path, even with storeCoverWithItem on', async () => {
    const { covers, metadataPath, itemPath } = coverService(true)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: true }, 'http://x/c.jpg')
    expect(result).toEqual({ cover: join(metadataPath, 'items', ID, 'cover.jpg') })
  })
})
