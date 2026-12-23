import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { loadConfig } from '../../src/config'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import type { MediaProbeData } from '../../src/media/media-probe-data'
import { probe } from '../../src/media/prober'
import { audioFileFromProbe, libraryFileFromPath } from '../../src/scanner/file-objects'
import { silenceConsole, warningsOf } from './log-lines'

// @ts-expect-error legacy CommonJS, no types
const LegacyLibraryFile = (await import('../../../legacy/server/objects/files/LibraryFile')).default as new () => { setDataFromPath(path: string, relPath: string): Promise<void>; toJSON(): unknown }
// @ts-expect-error legacy CommonJS, no types
const LegacyAudioFile = (await import('../../../legacy/server/objects/files/AudioFile')).default as new () => { setDataFromProbe(libraryFile: unknown, probeData: unknown): void; toJSON(): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyProber = (await import('../../../legacy/server/utils/prober')).default as { probe(file: string): Promise<unknown> }

setDefaultTimeout(30_000) // the first run of a cold ffprobe binary can take longer than Bun's 5 s
silenceConsole()

const NAMES = ['01.mp3', 'Cover.JPG', 'book.epub', 'desc.txt', 'metadata.opf', 'x.unknown', 'noext']
let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'abs-file-objects-'))
  for (const name of NAMES) writeFileSync(join(root, name), name)
  setSystemTime(new Date('2026-01-02T03:04:05.678Z'))
})
afterAll(() => {
  setSystemTime()
  rmSync(root, { recursive: true, force: true })
})

// `missing.mp3`: a failed stat has no `ino` key in JSON and null sizes and times.
test.each([...NAMES, 'missing.mp3'])('oracle: libraryFileFromPath(%p), keys in order', async (name) => {
  const legacy = await warningsOf(async () => {
    const file = new LegacyLibraryFile()
    await file.setDataFromPath(join(root, name), `CD1/${name}`)
    return JSON.stringify(file.toJSON())
  })
  const port = await warningsOf(async () => JSON.stringify(await libraryFileFromPath(join(root, name), `CD1/${name}`)))
  expect(port).toEqual(legacy)
})

const MEDIA = join(import.meta.dir, '../fixtures/media')
const runner = new FfmpegRunner({ config: loadConfig({ FFMPEG_PATH: process.env.FFMPEG_PATH, FFPROBE_PATH: process.env.FFPROBE_PATH }) })

test.each([join(MEDIA, 'tiny.mp3'), join(MEDIA, 'tiny-chapters.m4b'), join(import.meta.dir, '../../../contract/fixtures/media/podcasts/Fixture Podcast/ep1.mp3')])('oracle: audioFileFromProbe(%p), keys in order', async (path) => {
  const libraryFile = await libraryFileFromPath(path, basename(path))
  const legacy = new LegacyAudioFile()
  legacy.setDataFromProbe(libraryFile, await legacyProber.probe(path))
  expect(JSON.stringify(audioFileFromProbe(libraryFile, (await probe(runner, path)) as MediaProbeData))).toBe(JSON.stringify(legacy.toJSON()))
})
