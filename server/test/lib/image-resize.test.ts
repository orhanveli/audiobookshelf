import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { resizeImage } from '../../src/lib/image-resize'
import { logger } from '../../src/lib/logger'
import type { FfmpegResult, FfmpegRunner, FfmpegRunOptions } from '../../src/media/ffmpeg'

let quiet: ReturnType<typeof spyOn>[]
beforeEach(() => {
  quiet = (['debug', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
})
afterEach(() => {
  for (const s of quiet) s.mockRestore()
})

/** A runner that records each argument list and answers `result`. */
function fakeRunner(result: FfmpegResult) {
  const calls: string[][] = []
  const runner = {
    ffmpeg: async (args: string[], opts: FfmpegRunOptions = {}) => {
      calls.push(args)
      opts.onStart?.(`ffmpeg ${args.join(' ')}`)
      return result
    }
  } as unknown as FfmpegRunner
  return { runner, calls }
}

test("runs legacy's fluent arguments through the runner (every ffmpeg call goes through it) and resolves true", async () => {
  const { runner, calls } = fakeRunner({ code: 0, killed: false, signal: null, stderrTail: [] })
  expect(await resizeImage('/covers/-a.jpg', '/cache/covers/x_400.webp', 400, null, runner)).toBe(true)
  expect(await resizeImage('/covers/a.png', '/cache/covers/x_100x50.png', 100, 50, runner)).toBe(true)
  expect(calls).toEqual([
    ['-i', '/covers/-a.jpg', '-y', '-vf', 'scale=400:-1', '/cache/covers/x_400.webp'],
    ['-i', '/covers/a.png', '-y', '-vf', 'scale=100:50', '/cache/covers/x_100x50.png']
  ])
})

test("a failed or killed ffmpeg run logs legacy's line and resolves false", async () => {
  const errors = spyOn(logger, 'error').mockImplementation(() => {})
  try {
    const failed = fakeRunner({ code: 1, killed: false, signal: null, stderrTail: ['Input #0', '  Stream #0:0', 'Conversion failed!'] })
    expect(await resizeImage('/a.jpg', '/b.webp', 400, null, failed.runner)).toBe(false)
    const killed = fakeRunner({ code: null, killed: true, signal: 'SIGKILL', stderrTail: ['Input #0'] })
    expect(await resizeImage('/a.jpg', '/b.webp', 400, null, killed.runner)).toBe(false)
    // Legacy: `Resize Image Error ${err} ${stdout} ${stderr}`, stdout empty
    expect(errors.mock.calls).toEqual([['[FfmpegHelpers] Resize Image Error Error: ffmpeg exited with code 1: Conversion failed!  Input #0\n  Stream #0:0\nConversion failed!'], ['[FfmpegHelpers] Resize Image Error Error: ffmpeg was killed with signal SIGKILL  Input #0']])
  } finally {
    errors.mockRestore()
  }
})

test('a runner that cannot spawn resolves false', async () => {
  const runner = { ffmpeg: async () => Promise.reject(new Error('spawn failed')) } as unknown as FfmpegRunner
  expect(await resizeImage('/a.jpg', '/b.webp', 400, null, runner)).toBe(false)
})
