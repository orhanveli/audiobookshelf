// Legacy utils/parsers/parseOverdriveMediaMarkers.js: chapters from the OverDrive MediaMarkers tag of each audio file.
// Logic from benonymity's OverdriveChapterizer (https://github.com/benonymity/OverdriveChapterizer/blob/main/chapters.py).
import { parseString } from 'xml2js'
import type { AudioFileObject, ChapterObject } from '../../db/json-types'
import { logger } from '../../lib/logger'

type Marker = Record<string, string>
type MarkerAudioFile = Pick<AudioFileObject, 'duration' | 'metaTags'>

/** One array of `{ Name, Time }` per audio file whose marker XML parsed and holds only text, with OverDrive's sub-chapters removed. */
function cleanOverdriveMediaMarkers(overdriveMediaMarkers: string[]): Marker[][] {
  logger.debug('[parseOverdriveMediaMarkers] Cleaning up overdrive media markers')
  const parsedOverdriveMediaMarkers: Marker[][] = []
  overdriveMediaMarkers.forEach((item) => {
    let parsedResult: Marker[] | null = null
    // xml2js calls back synchronously for a string; `Markers.Marker` values are arrays of strings
    parseString(item, (_err: Error | null, result: any) => {
      if (result?.Markers?.Marker) parsedResult = objectValuesArrayToString(result.Markers.Marker)
    })
    if (parsedResult) parsedOverdriveMediaMarkers.push(parsedResult)
  })
  return removeExtraChapters(parsedOverdriveMediaMarkers)
}

/** Null when a value is not text: an element with attributes or children is an object. */
function objectValuesArrayToString(arrayOfObjects: Record<string, unknown>[]): Marker[] | null {
  logger.debug('[parseOverdriveMediaMarkers] Converting Marker object values from arrays to strings')
  const isText = (value: unknown) => [value].flat().every((v) => typeof v === 'string')
  if (!arrayOfObjects.every((item) => typeof item !== 'object' || Object.values(item).every(isText))) return null
  arrayOfObjects.forEach((item) => {
    // A text-only <Marker> parses to a string: legacy's sloppy-mode assignment to its index is a no-op
    if (typeof item !== 'object') return
    Object.keys(item).forEach((key) => {
      item[key] = String(item[key])
    })
  })
  return arrayOfObjects as Marker[]
}

// OverDrive sometimes has weird chapters and subchapters defined; they are not necessary
function removeExtraChapters(parsedOverdriveMediaMarkers: Marker[][]): Marker[][] {
  logger.debug('[parseOverdriveMediaMarkers] Removing any unnecessary chapters')
  const weirdChapterFilterRegex = /([(]\d|[cC]ontinued)/
  return parsedOverdriveMediaMarkers.map((item) => item.filter((chapter) => !weirdChapterFilterRegex.test(chapter.Name!)))
}

function addChapterEndTimes(chapters: ChapterObject[], totalAudioDuration: number): ChapterObject[] {
  logger.debug('[parseOverdriveMediaMarkers] Adding chapter end times')
  chapters.forEach((chapter, chapterIndex) => {
    chapter.end = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1]!.start : totalAudioDuration
  })
  return chapters
}

function generateParsedChapters(includedAudioFiles: MarkerAudioFile[], cleanedOverdriveMediaMarkers: Marker[][]): ChapterObject[] {
  logger.debug('[parseOverdriveMediaMarkers] Generating new chapters for ABS')
  const parsedChapters: ChapterObject[] = []
  let length = 0.0
  let index = 0
  let time = 0.0

  // The inner arrays match the included audio files, so each track's duration offsets the start times of the chapters after it
  includedAudioFiles.forEach((track, trackIndex) => {
    cleanedOverdriveMediaMarkers[trackIndex]!.forEach((chapter) => {
      const timeParts = chapter.Time!.split(':')
      time = length + parseFloat(timeParts.pop()!) // seconds
      if (timeParts.length) time += parseFloat(timeParts.pop()!) * 60 // minutes
      if (timeParts.length) time += parseFloat(timeParts.pop()!) * 3600 // hours
      // `end` is set by addChapterEndTimes, after `title`, as legacy's key order
      parsedChapters.push({ id: index++, start: time, title: chapter.Name } as ChapterObject)
    })
    length += track.duration
  })

  return addChapterEndTimes(parsedChapters, length)
}

/** Legacy `parseOverdriveMediaMarkersAsChapters`: null when no file has markers, the parsed markers do not match the files one to one, or (legacy throws) one cannot be read. */
export function parseOverdriveMediaMarkersAsChapters(includedAudioFiles: MarkerAudioFile[]): ChapterObject[] | null {
  const overdriveMediaMarkers = includedAudioFiles.map((af) => af.metaTags.tagOverdriveMediaMarker).filter((af): af is string => !!af)
  if (!overdriveMediaMarkers.length) return null

  const cleanedOverdriveMediaMarkers = cleanOverdriveMediaMarkers(overdriveMediaMarkers)
  // generateParsedChapters needs one marker list per included audio file
  if (cleanedOverdriveMediaMarkers.length !== includedAudioFiles.length) return null
  if (cleanedOverdriveMediaMarkers.flat().some((marker) => typeof marker.Time !== 'string')) return null
  return generateParsedChapters(includedAudioFiles, cleanedOverdriveMediaMarkers)
}
