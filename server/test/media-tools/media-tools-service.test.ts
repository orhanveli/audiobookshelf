import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { join } from 'node:path'
import { loadConfig } from '../../src/config'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import { ffMetadataObject } from '../../src/media-tools/ffmetadata'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import type { PortContext } from '../../src/ports/context'
import { useTempDir } from '../auth/helpers'
import { loadFixtureItem } from '../helpers/fixture-items'

// @ts-expect-error legacy CommonJS, no types
const legacyProber = (await import('../../../legacy/server/utils/prober')).default as { rawProbe(file: string): Promise<unknown> }

setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s

const TINY_M4B = join(import.meta.dir, '../fixtures/media/tiny-chapters.m4b')
const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })
const plain = (x: unknown) => JSON.parse(JSON.stringify(x))

describe('MediaToolsService', () => {
  useTempDir()

  async function service() {
    const { deps, item } = await loadFixtureItem('book-solo')
    const ctx: PortContext = { ...deps, ports: () => deps.ports, deps: () => ({ ...deps, media: runner }) }
    return { tools: new MediaToolsService(ctx), item }
  }

  test('ffprobe deep-equals legacy prober.rawProbe of the same file', async () => {
    const { tools } = await service()
    expect(plain(await tools.ffprobe(TINY_M4B))).toEqual(plain(await legacyProber.rawProbe(TINY_M4B)))
  })

  test('metadataObject of fixture Book Solo equals ffMetadataObject(item, 1)', async () => {
    const { tools, item } = await service()
    expect(await tools.metadataObject(item)).toEqual(ffMetadataObject(item, 1))
  })

  test('the members MT2 and MT3 implement answer idle until then', async () => {
    const { tools, item } = await service()
    expect(tools.isEncoding(item.id)).toBe(false)
    expect(tools.isEmbedding(item.id)).toBe(false)
  })
})
