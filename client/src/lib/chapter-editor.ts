import type { Chapter } from '@/api/types/library-item'
import type { ChapterLookupData, LookupChapter } from '@/api/types/audiobook-tools'
import { extname } from './path'

// Pure ports of the chapter-editing methods of legacy `pages/audiobook/_id/chapters.vue` (legacy mutated in place; these return new values).

/** A row of the chapter editor. `start` is a string while the seconds input is being typed in (legacy `v-model`), until `checkChapters`. */
export interface EditorChapter {
  id: number
  start: number | string
  end: number
  title: string
  error?: string | null
}

export interface ChapterErrorMessages {
  firstNotZero: string
  startLtPrev: string
  startGteDuration: string
}

/** Legacy `checkChapters`: renumber, coerce, trim, flag errors, and compare with the saved chapters. */
export function checkChapters(newChapters: EditorChapter[], chapters: Chapter[], mediaDuration: number, msgs: ChapterErrorMessages): { chapters: EditorChapter[]; hasChanges: boolean } {
  let previousStart = 0
  let hasChanges = newChapters.length !== chapters.length
  const out: EditorChapter[] = []

  for (let i = 0; i < newChapters.length; i++) {
    const c: EditorChapter = { ...newChapters[i], id: i, start: Number(newChapters[i].start), title: (newChapters[i].title || '').trim() }
    const start = c.start as number
    if (i === 0 && start !== 0) c.error = msgs.firstNotZero
    else if (start <= previousStart && i > 0) c.error = msgs.startLtPrev
    else if (start >= mediaDuration) c.error = msgs.startGteDuration
    else c.error = null
    previousStart = start
    out.push(c)

    if (hasChanges) continue
    const existing = chapters[i]
    if (!existing || start !== existing.start || c.end !== existing.end || c.title !== existing.title) hasChanges = true
  }
  return { chapters: out, hasChanges }
}

/** Legacy `path.basename(name, path.extname(name))` for a bare file name. */
function stripExtension(filename: string): string {
  return filename.slice(0, filename.length - extname(filename).length)
}

/** Legacy `setChaptersFromTracks`. */
export function chaptersFromTracks(tracks: { duration: number; metadata: { filename: string } }[]): EditorChapter[] {
  let start = 0
  return tracks.map((track, id) => {
    const chapter = { id, title: stripExtension(track.metadata.filename), start, end: start + track.duration }
    start += track.duration
    return chapter
  })
}

/** Legacy `shiftChapterTimes`: `null` when it does nothing, `'all-locked'` for the warning toast. */
export function shiftChapterTimes(chapters: EditorChapter[], locked: ReadonlySet<number>, shiftAmount: number | string, mediaDuration: number): EditorChapter[] | 'all-locked' | null {
  if (!shiftAmount || isNaN(Number(shiftAmount)) || chapters.length <= 1) return null
  const amount = Number(shiftAmount)
  if (!chapters.some((c) => !locked.has(c.id))) return 'all-locked'
  return chapters.map((c, i) => {
    if (locked.has(c.id)) return c
    return { ...c, end: Math.min(c.end + amount, mediaDuration), start: i > 0 ? Math.max(0, Number(c.start) + amount) : c.start }
  })
}

/** Legacy `toggleChapterLock`: shift+click sets the range from the last clicked chapter to the clicked one's new state. */
export function toggleLock(locked: ReadonlySet<number>, chapterId: number, shiftKey: boolean, lastSelectedLockIndex: number | null): Set<number> {
  const next = new Set(locked)
  if (shiftKey && lastSelectedLockIndex !== null) {
    const shouldLock = !next.has(chapterId)
    for (let i = Math.min(lastSelectedLockIndex, chapterId); i <= Math.max(lastSelectedLockIndex, chapterId); i++) {
      if (shouldLock) next.add(i)
      else next.delete(i)
    }
  } else if (next.has(chapterId)) next.delete(chapterId)
  else next.add(chapterId)
  return next
}

/** Legacy `removeBrandingFromData` on a copy. */
export function removeBrandingFromData(data: ChapterLookupData): ChapterLookupData {
  try {
    const intro = data.brandIntroDurationMs
    const outro = data.brandOutroDurationMs
    const chapters = data.chapters.map((chapter, i) => {
      // Legacy: an intro longer than the first chapter should never happen; such a chapter goes to the next second.
      if (chapter.startOffsetMs < intro) return { ...chapter, startOffsetMs: i * 1000, startOffsetSec: i }
      const startOffsetMs = chapter.startOffsetMs - intro
      return { ...chapter, startOffsetMs, startOffsetSec: Math.floor(startOffsetMs / 1000) }
    })
    const last = chapters[chapters.length - 1]
    if (last && last.lengthMs <= outro) chapters.pop()
    const runtimeLengthMs = data.runtimeLengthMs - (intro + outro)
    return { ...data, chapters, runtimeLengthMs, runtimeLengthSec: Math.floor(runtimeLengthMs / 1000) }
  } catch {
    return data
  }
}

/** Legacy `applyChapterNamesOnly`. */
export function applyChapterNamesOnly(chapters: EditorChapter[], lookup: LookupChapter[], locked: ReadonlySet<number>): EditorChapter[] {
  return chapters.map((c, i) => (lookup[i] && !locked.has(c.id) ? { ...c, title: lookup[i].title } : c))
}

/** Legacy `applyChapterData`: lookup chapters that start inside the book replace the unlocked chapters in order. */
export function applyChapterData(chapters: EditorChapter[], lookup: LookupChapter[], locked: ReadonlySet<number>, mediaDuration: number): EditorChapter[] {
  const audible = lookup.filter((c) => c.startOffsetSec < mediaDuration).map((c, id) => ({ id, start: c.startOffsetMs / 1000, end: Math.min(mediaDuration, (c.startOffsetMs + c.lengthMs) / 1000), title: c.title }))
  const merged: EditorChapter[] = []
  let audibleIdx = 0
  for (let i = 0; i < Math.max(chapters.length, audible.length); i++) {
    if (locked.has(i) && chapters[i]) merged.push({ ...chapters[i], id: i })
    else if (audible[audibleIdx]) merged.push({ ...audible[audibleIdx++], id: i })
    else if (chapters[i]) merged.push({ ...chapters[i], id: i })
  }
  return merged
}

export interface BulkPattern {
  before: string
  after: string
  startingNumber: number
  originalPadding: number
  hasLeadingZeros: boolean
}

/** Legacy `handleBulkChapterAdd`: the first number in the input and the text around it; `null` when there is none. */
export function detectBulkPattern(input: string): BulkPattern | null {
  const match = input.match(/(\d+)/)
  if (!match || match.index === undefined) return null
  const digits = match[1]
  return { before: input.substring(0, match.index), after: input.substring(match.index + digits.length), startingNumber: parseInt(digits), originalPadding: digits.length, hasLeadingZeros: digits.length > 1 && digits.startsWith('0') }
}

/** Legacy `formatNumberWithPadding`. */
export function formatNumberWithPadding(n: number, pattern: BulkPattern | null): string {
  if (!pattern || !pattern.hasLeadingZeros || !pattern.originalPadding) return n.toString()
  return n.toString().padStart(pattern.originalPadding, '0')
}

/** Legacy `addBulkChapters` (its end formula `start + i + i` is kept; save recomputes every end). */
export function bulkChapters(chapters: EditorChapter[], pattern: BulkPattern, count: number, mediaDuration: number): EditorChapter[] {
  const last = chapters[chapters.length - 1]
  const baseStart = last ? Number(last.start) + 1 : 0
  const out = [...chapters]
  for (let i = 0; i < count; i++) {
    const n = pattern.startingNumber + i
    const formatted = pattern.hasLeadingZeros && pattern.originalPadding > 1 ? n.toString().padStart(pattern.originalPadding, '0') : n.toString()
    const start = baseStart + i
    out.push({ id: out.length, start, end: Math.min(start + i + i, mediaDuration), title: `${pattern.before}${formatted}${pattern.after}` })
  }
  return out
}

/** Legacy `addSingleChapterFromInput`. */
export function singleChapterFromInput(chapters: EditorChapter[], title: string, mediaDuration: number): EditorChapter[] {
  const last = chapters[chapters.length - 1]
  const start = last ? last.end : 0
  return [...chapters, { id: chapters.length, start, end: Math.min(start + 300, mediaDuration), title }]
}
