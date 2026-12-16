// Legacy utils/ffmpegHelpers.js: `escapeSingleQuotes`, `writeConcatFile` (:10-49), `addCoverAndMetadataToFile` (:302-394).
// fluent-ffmpeg is not ported: each argument list is the one legacy's fluent command builds (`_getArguments()`), pinned by tests.
import { rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { copyToExisting } from '../lib/file-ops'
import { logger } from '../lib/logger'
import type { FfmpegResult, FfmpegRunner } from '../media/ffmpeg'

/** A ' within a quoted string is escaped with '\'' in ffmpeg (ffmpeg-utils "Quoting and escaping"). */
export const escapeSingleQuotes = (path: string): string => path.replace(/'/g, "'\\''")

export interface ConcatTrack {
  index: number
  duration: number
  metadata: { path: string }
}

/** The concat list legacy writes; `startTime` is for streams starting part-way through a book. */
export function concatFileContent(tracks: ConcatTrack[], startTime = 0): { content: string; firstTrackStartTime: number } {
  let trackToStartWithIndex = 0
  let firstTrackStartTime = 0
  // Find the first track ending after startTime
  if (startTime > 0) {
    let currTrackEnd = 0
    const startingTrack = tracks.find((t) => {
      currTrackEnd += t.duration
      return startTime < currTrackEnd
    })
    if (startingTrack) {
      firstTrackStartTime = currTrackEnd - startingTrack.duration
      trackToStartWithIndex = startingTrack.index
    }
  }
  const content = tracks
    .filter((t) => t.index >= trackToStartWithIndex)
    .map((t) => "file '" + escapeSingleQuotes(t.metadata.path) + "'\n" + `duration ${t.duration}`)
    .join('\n\n')
  return { content, firstTrackStartTime }
}

/** Legacy `writeConcatFile`: the first included track's start time, or null when the write failed (logged). */
export async function writeConcatFile(tracks: ConcatTrack[], outputPath: string, startTime = 0): Promise<number | null> {
  const { content, firstTrackStartTime } = concatFileContent(tracks, startTime)
  try {
    await writeFile(outputPath, content)
    return firstTrackStartTime
  } catch (error) {
    logger.error(`[ffmpegHelpers] Failed to write stream concat file at "${outputPath}"`, error)
    return null
  }
}

export interface EmbedInput {
  audioFilePath: string
  coverFilePath: string | null
  metadataFilePath: string
  track: number | null
  mimeType: string | null
}

/** `<dir>/<base>.tmp<ext>` (legacy `tempFilePath`). */
export function embedTempPath(audioFilePath: string): string {
  const ext = extname(audioFilePath)
  return join(dirname(audioFilePath), `${basename(audioFilePath, ext)}.tmp${ext}`)
}

/** The arguments legacy's `addCoverAndMetadataToFile` fluent command runs. */
export function embedArgs(input: EmbedInput): string[] {
  const { audioFilePath, coverFilePath, metadataFilePath, track, mimeType } = input
  const args = ['-i', audioFilePath, '-i', metadataFilePath]
  if (coverFilePath) args.push('-i', coverFilePath)
  args.push('-y', '-map', '0:a', '-map_metadata', '1', '-map_metadata', '0', '-map_chapters', '1', '-c', 'copy')
  if (track && !Number.isNaN(track)) args.push('-metadata', `track=${track}`)
  if (mimeType === 'audio/mp4') args.push('-f', 'mp4')
  else if (mimeType === 'audio/mpeg') args.push('-id3v2_version', '3')
  if (coverFilePath) {
    args.push('-map', '2:v', '-disposition:v:0', 'attached_pic', '-metadata:s:v', 'title=Cover', '-metadata:s:v', 'comment=Cover')
    if (extname(coverFilePath).toLowerCase() === '.webp') args.push('-c:v', 'mjpeg') // convert webp images to jpeg
  } else {
    args.push('-map', '0:v?') // retain video stream from input file if exists
  }
  args.push(embedTempPath(audioFilePath))
  return args
}

/** fluent's `utils.extractError`: the last stderr lines that don't start with a space or `[`. */
const extractError = (lines: string[]) => lines.reduce<string[]>((messages, line) => (line.startsWith(' ') || line.startsWith('[') ? [] : [...messages, line]), []).join('\n')

/** Legacy fluent error text: `ffmpeg exited with code <n>: <extractError(last 100 stderr lines)>`, `ffmpeg was killed with signal SIGKILL`, or null on success. */
export function fluentErrorMessage(result: FfmpegResult, stderrLines: string[]): string | null {
  if (result.killed) return 'ffmpeg was killed with signal SIGKILL'
  if (result.code === 0) return null
  return `ffmpeg exited with code ${result.code}: ${extractError(stderrLines)}`
}

const FLUENT_STDERR_LINES = 100 // fluent's default `stdoutLines`, which also sizes its stderr ring

/**
 * Legacy `addCoverAndMetadataToFile`: run, copy temp over the original, remove temp. Rejects `Error('FFMPEG_CANCELED')` when killed,
 * `Error(fluentErrorMessage)` on failure. `durationSeconds` turns progress seconds into the percent legacy's callback gets.
 */
export async function embedFile(runner: FfmpegRunner, input: EmbedInput, durationSeconds: number, onPercent: ((percent: number) => void) | null, signal?: AbortSignal): Promise<void> {
  const stderr: string[] = []
  let result: FfmpegResult
  try {
    result = await runner.ffmpeg(embedArgs(input), {
      signal,
      onStart: (commandLine) => logger.debug('[ffmpegHelpers] Spawned Ffmpeg with command: ' + commandLine),
      onStderrLine: (line) => {
        stderr.push(line)
        if (stderr.length > FLUENT_STDERR_LINES) stderr.shift()
      },
      onProgress: (progress) => {
        const percent = (progress.seconds / durationSeconds) * 100
        if (!onPercent || !percent) return
        logger.debug(`[ffmpegHelpers] Progress: ${percent}%`)
        onPercent(percent)
      }
    })
  } catch (error) {
    // fluent's 'error' for a spawn failure
    logger.error('Error adding cover image and metadata:', error)
    throw error
  }

  const message = fluentErrorMessage(result, stderr)
  if (result.killed) {
    logger.info(`[ffmpegHelpers] addCoverAndMetadataToFile Killed by User`)
    throw new Error('FFMPEG_CANCELED')
  }
  if (message) {
    const err = new Error(message)
    logger.error('Error adding cover image and metadata:', err)
    logger.error('ffmpeg stdout:', '')
    logger.error('ffmpeg stderr:', stderr.join('\n'))
    throw err
  }

  const tempFilePath = embedTempPath(input.audioFilePath)
  logger.debug('[ffmpegHelpers] ffmpeg stdout:', '')
  logger.debug('[ffmpegHelpers] ffmpeg stderr:', stderr.join('\n'))
  logger.debug('[ffmpegHelpers] Moving temp file to audio file path:', `"${tempFilePath}"`, '->', `"${input.audioFilePath}"`)
  try {
    await copyToExisting(tempFilePath, input.audioFilePath)
    await rm(tempFilePath, { force: true })
  } catch (error) {
    logger.error(`[ffmpegHelpers] Failed to move temp file to audio file path: "${tempFilePath}" -> "${input.audioFilePath}"`, error)
    throw error
  }
}
