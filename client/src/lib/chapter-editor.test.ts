import { describe, expect, test } from 'vitest'
import type { Chapter } from '@/api/types/library-item'
import { applyChapterData, applyChapterNamesOnly, bulkChapters, checkChapters, chaptersFromTracks, detectBulkPattern, formatNumberWithPadding, removeBrandingFromData, shiftChapterTimes, singleChapterFromInput, toggleLock, type EditorChapter } from './chapter-editor'

const msgs = { firstNotZero: 'first', startLtPrev: 'ltprev', startGteDuration: 'gte' }
const ch = (id: number, start: number | string, end: number, title = `C${id}`): EditorChapter => ({ id, start, end, title })

describe('checkChapters', () => {
  test('renumbers ids, coerces start to a number, trims titles and flags errors like legacy', () => {
    const r = checkChapters([ch(5, '0', 10, ' A '), ch(9, 0, 20, 'B'), ch(2, 100, 30, 'C'), ch(3, 50, 60, 'D')], [], 100, msgs)
    expect(r.chapters.map((c) => [c.id, c.start, c.title, c.error])).toEqual([
      [0, 0, 'A', null],
      [1, 0, 'B', 'ltprev'],
      [2, 100, 'C', 'gte'],
      [3, 50, 'D', 'ltprev']
    ])
    expect(r.hasChanges).toBe(true)
  })

  test('the first chapter must start at 0', () => {
    expect(checkChapters([ch(0, 3, 10)], [], 100, msgs).chapters[0].error).toBe('first')
  })

  test('no changes when start, end and title match the saved chapters', () => {
    const saved: Chapter[] = [
      { id: 0, start: 0, end: 10, title: 'A' },
      { id: 1, start: 10, end: 20, title: 'B' }
    ]
    expect(
      checkChapters(
        saved.map((c) => ({ ...c })),
        saved,
        100,
        msgs
      ).hasChanges
    ).toBe(false)
    expect(checkChapters([ch(0, 0, 10, 'A'), ch(1, 10, 20, 'B2')], saved, 100, msgs).hasChanges).toBe(true)
    expect(checkChapters([ch(0, 0, 10, 'A')], saved, 100, msgs).hasChanges).toBe(true)
  })

  test('does not mutate its input', () => {
    const input = [ch(4, '0', 10, ' A ')]
    checkChapters(input, [], 100, msgs)
    expect(input[0]).toEqual(ch(4, '0', 10, ' A '))
  })
})

test('chaptersFromTracks: one chapter per included track, titled by file name without extension', () => {
  const tracks = [
    { duration: 10.5, metadata: { filename: 'Part 01.mp3' } },
    { duration: 20, metadata: { filename: 'part.two.m4a' } },
    { duration: 5, metadata: { filename: 'noext' } }
  ]
  expect(chaptersFromTracks(tracks)).toEqual([
    { id: 0, title: 'Part 01', start: 0, end: 10.5 },
    { id: 1, title: 'part.two', start: 10.5, end: 30.5 },
    { id: 2, title: 'noext', start: 30.5, end: 35.5 }
  ])
})

describe('shiftChapterTimes', () => {
  test('shifts unlocked chapters: every end (capped at the duration), every start but the first (not below 0)', () => {
    const r = shiftChapterTimes([ch(0, 0, 10), ch(1, 10, 20), ch(2, 20, 95)], new Set([1]), 10, 100)
    expect(r).toEqual([ch(0, 0, 20), ch(1, 10, 20), ch(2, 30, 100)])
    expect(shiftChapterTimes([ch(0, 0, 10), ch(1, 10, 20)], new Set(), -15, 100)).toEqual([ch(0, 0, -5), ch(1, 0, 5)])
  })

  test('returns "all-locked" when no chapter is unlocked, and null for a non-number or a single chapter', () => {
    expect(shiftChapterTimes([ch(0, 0, 10), ch(1, 10, 20)], new Set([0, 1]), 5, 100)).toBe('all-locked')
    expect(shiftChapterTimes([ch(0, 0, 10), ch(1, 10, 20)], new Set(), 'x', 100)).toBeNull()
    expect(shiftChapterTimes([ch(0, 0, 10), ch(1, 10, 20)], new Set(), 0, 100)).toBeNull()
    expect(shiftChapterTimes([ch(0, 0, 10)], new Set(), 5, 100)).toBeNull()
  })
})

test('toggleLock: a click toggles one chapter, shift+click sets the range from the last one to the clicked state', () => {
  let locked = toggleLock(new Set(), 1, false, null)
  expect([...locked]).toEqual([1])
  locked = toggleLock(locked, 4, true, 1)
  expect([...locked].sort()).toEqual([1, 2, 3, 4])
  locked = toggleLock(locked, 2, true, 4)
  expect([...locked]).toEqual([1])
})

describe('lookup', () => {
  const lookup = {
    brandIntroDurationMs: 2000,
    brandOutroDurationMs: 3000,
    runtimeLengthMs: 100000,
    runtimeLengthSec: 100,
    chapters: [
      { title: 'L0', startOffsetMs: 0, startOffsetSec: 0, lengthMs: 40000 },
      { title: 'L1', startOffsetMs: 40000, startOffsetSec: 40, lengthMs: 57000 },
      { title: 'Outro', startOffsetMs: 97000, startOffsetSec: 97, lengthMs: 3000 }
    ]
  }

  test('removeBrandingFromData drops the intro from every start, the outro chapter and both from the runtime', () => {
    const r = removeBrandingFromData(structuredClone(lookup))
    expect(r.chapters.map((c) => [c.startOffsetMs, c.startOffsetSec])).toEqual([
      [0, 0],
      [38000, 38]
    ])
    expect([r.runtimeLengthMs, r.runtimeLengthSec]).toEqual([95000, 95])
  })

  test('applyChapterData keeps locked chapters in place and fills the rest from the lookup, dropping chapters that start after the duration', () => {
    // Legacy: a locked chapter takes a slot, so the merge stops at max(current, lookup) chapters and drops the rest.
    expect(applyChapterData([ch(0, 0, 5, 'Mine'), ch(1, 5, 10, 'Mine 2')], lookup.chapters, new Set([0]), 90)).toEqual([
      { id: 0, start: 0, end: 5, title: 'Mine' },
      { id: 1, start: 0, end: 40, title: 'L0' }
    ])
    expect(applyChapterData([ch(0, 0, 5, 'Mine')], lookup.chapters, new Set(), 90)).toEqual([
      { id: 0, start: 0, end: 40, title: 'L0' },
      { id: 1, start: 40, end: 90, title: 'L1' }
    ])
  })

  test('applyChapterNamesOnly renames unlocked chapters by position', () => {
    expect(applyChapterNamesOnly([ch(0, 0, 5, 'a'), ch(1, 5, 10, 'b'), ch(2, 10, 20, 'c'), ch(3, 20, 30, 'd')], lookup.chapters, new Set([1])).map((c) => c.title)).toEqual(['L0', 'b', 'Outro', 'd'])
  })
})

describe('bulk input', () => {
  test('detectBulkPattern finds the first number and its zero padding; none for text without digits', () => {
    expect(detectBulkPattern('Chapter 007 end')).toEqual({ before: 'Chapter ', after: ' end', startingNumber: 7, originalPadding: 3, hasLeadingZeros: true })
    expect(detectBulkPattern('Part 1')).toEqual({ before: 'Part ', after: '', startingNumber: 1, originalPadding: 1, hasLeadingZeros: false })
    expect(detectBulkPattern('Intro')).toBeNull()
  })

  test('formatNumberWithPadding pads only when the pattern had leading zeros', () => {
    expect(formatNumberWithPadding(8, { before: '', after: '', startingNumber: 7, originalPadding: 3, hasLeadingZeros: true })).toBe('008')
    expect(formatNumberWithPadding(8, { before: '', after: '', startingNumber: 7, originalPadding: 1, hasLeadingZeros: false })).toBe('8')
  })

  test('bulkChapters appends count chapters one second apart after the last start (legacy end formula)', () => {
    const pattern = detectBulkPattern('Chapter 09')!
    expect(bulkChapters([ch(0, 0, 50, 'A')], pattern, 3, 100)).toEqual([ch(0, 0, 50, 'A'), { id: 1, start: 1, end: 1, title: 'Chapter 09' }, { id: 2, start: 2, end: 4, title: 'Chapter 10' }, { id: 3, start: 3, end: 7, title: 'Chapter 11' }])
  })

  test('singleChapterFromInput appends a five minute chapter at the last end, capped at the duration', () => {
    expect(singleChapterFromInput([ch(0, 0, 50, 'A')], 'Intro', 200)).toEqual([ch(0, 0, 50, 'A'), { id: 1, start: 50, end: 200, title: 'Intro' }])
    expect(singleChapterFromInput([], 'Intro', 1000)).toEqual([{ id: 0, start: 0, end: 300, title: 'Intro' }])
  })
})
