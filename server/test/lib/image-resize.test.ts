import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { resizeImage } from '../../src/lib/image-resize'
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
  const { runner, calls } = fakeRunner({ code: 0, killed: false, stderrTail: [] })
  expect(await resizeImage('/covers/-a.jpg', '/cache/covers/x_400.webp', 400, null, runner)).toBe(true)
  expect(await resizeImage('/covers/a.png', '/cache/covers/x_100x50.png', 100, 50, runner)).toBe(true)
  expect(calls).toEqual([
    ['-i', '/covers/-a.jpg', '-y', '-vf', 'scale=400:-1', '/cache/covers/x_400.webp'],
    ['-i', '/covers/a.png', '-y', '-vf', 'scale=100:50', '/cache/covers/x_100x50.png']
  ])
})

test('a failed or killed ffmpeg run resolves false', async () => {
  expect(await resizeImage('/a.jpg', '/b.webp', 400, null, fakeRunner({ code: 1, killed: false, stderrTail: ['x'] }).runner)).toBe(false)
  expect(await resizeImage('/a.jpg', '/b.webp', 400, null, fakeRunner({ code: null, killed: true, stderrTail: [] }).runner)).toBe(false)
})

test('a runner that cannot spawn resolves false', async () => {
  const runner = { ffmpeg: async () => Promise.reject(new Error('spawn failed')) } as unknown as FfmpegRunner
  expect(await resizeImage('/a.jpg', '/b.webp', 400, null, runner)).toBe(false)
})
