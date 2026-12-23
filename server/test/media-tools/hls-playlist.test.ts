import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hlsPlaylist } from '../../src/media-tools/hls-playlist'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/generators/hlsPlaylistGenerator')).default as (outputPath: string, segmentName: string, duration: number, segmentLength: number, segmentType: string) => Promise<void>

test.each([0, 6, 6.5, 3600.25])('duration %p: the playlist legacy writes', async (duration) => {
  const dir = mkdtempSync(join(tmpdir(), 'abs-hls-'))
  try {
    const path = join(dir, 'output.m3u8')
    for (const type of ['mpegts', 'fmp4'] as const) {
      await legacy(path, 'output', duration, 6, type)
      expect(hlsPlaylist('output', duration, 6, type)).toBe(readFileSync(path, 'utf8'))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
