import { expect, test } from 'bun:test'
import { TrackProgressMonitor } from '../../src/media-tools/track-progress'

// @ts-expect-error legacy CommonJS, no types
const LegacyMonitor = (await import('../../../legacy/server/objects/TrackProgressMonitor')).default as typeof TrackProgressMonitor

/** Every callback with its arguments, in call order. */
function record(Monitor: typeof TrackProgressMonitor, durations: number[], run: (m: TrackProgressMonitor) => void) {
  const calls: unknown[][] = []
  const monitor = new Monitor(
    durations,
    (i) => calls.push(['started', i]),
    (i, inTrack, total) => calls.push(['progress', i, inTrack, total]),
    (i) => calls.push(['finished', i])
  )
  run(monitor)
  return calls
}

test('durations [10, 30, 60], updates 5, 40, 101: the same callback sequence as legacy', () => {
  const run = (m: TrackProgressMonitor) => {
    m.update(5)
    m.update(40)
    m.update(101)
  }
  const ours = record(TrackProgressMonitor, [10, 30, 60], run)
  expect(ours).toEqual(record(LegacyMonitor, [10, 30, 60], run))
  expect(ours[0]).toEqual(['started', 0])
  expect(ours.at(-1)).toEqual(['finished', 2])
})

test('finish() after a partial update: the same sequence as legacy', () => {
  const run = (m: TrackProgressMonitor) => {
    m.update(12.5)
    m.finish()
    m.update(50)
  }
  expect(record(TrackProgressMonitor, [10, 30, 60], run)).toEqual(record(LegacyMonitor, [10, 30, 60], run))
})
