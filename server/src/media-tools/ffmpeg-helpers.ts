// Legacy utils/ffmpegHelpers.js: `escapeSingleQuotes`, `writeConcatFile` (:10-49), `addCoverAndMetadataToFile` (:302-394), `mergeAudioFiles` (:447-520); objects/Stream.js: the arguments of `start` (:254-325).
// fluent-ffmpeg is not ported: each argument list is the one legacy's fluent command builds (`_getArguments()`), pinned by tests.
import { rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { logger } from '../lib/logger'
import { AUDIO_MIME_TYPES } from '../lib/mime'
import { fitFilename } from '../lib/upload-path'
import { extractError, type FfmpegResult, type FfmpegRunner, type FfmpegRunOptions } from '../media/ffmpeg'
import type { EncodeOptions } from './encode-options'
import { freePath, replaceOriginal } from './original-files'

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
  /** Chapters in the metadata file. */
  chapterCount?: number
}

/** The Nero chapter list counts in one byte. */
const MAX_NERO_CHAPTERS = 255

/** `<dir>/.<base>.tmp<ext>` (legacy `tempFilePath`, without the dot): scans and the watcher ignore dot files. */
export function embedTempPath(audioFilePath: string): string {
  const ext = extname(audioFilePath)
  return join(dirname(audioFilePath), fitFilename(`.${basename(audioFilePath, ext)}`, `.tmp${ext}`))
}

/** The arguments legacy's `addCoverAndMetadataToFile` fluent command runs, but for `chapterCount`. */
export function embedArgs(input: EmbedInput, tempFilePath = embedTempPath(input.audioFilePath)): string[] {
  const { audioFilePath, coverFilePath, metadataFilePath, track, mimeType } = input
  const args = ['-i', audioFilePath, '-i', metadataFilePath]
  if (coverFilePath) args.push('-i', coverFilePath)
  args.push('-y', '-map', '0:a', '-map_metadata', '1', '-map_metadata', '0', '-map_chapters', '1', '-c', 'copy')
  if (track && !Number.isNaN(track)) args.push('-metadata', `track=${track}`)
  if (mimeType === 'audio/mp4') {
    args.push('-f', 'mp4')
    // Players that find a Nero list ignore the QuickTime one, which has every chapter (upstream #4505).
    if ((input.chapterCount ?? 0) > MAX_NERO_CHAPTERS) args.push('-movflags', 'disable_chpl')
  } else if (mimeType === 'audio/mpeg') args.push('-id3v2_version', '3')
  if (coverFilePath) {
    args.push('-map', '2:v', '-disposition:v:0', 'attached_pic', '-metadata:s:v', 'title=Cover', '-metadata:s:v', 'comment=Cover')
    if (extname(coverFilePath).toLowerCase() === '.webp') args.push('-c:v', 'mjpeg') // convert webp images to jpeg
  } else {
    args.push('-map', '0:v?') // retain video stream from input file if exists
  }
  args.push(tempFilePath)
  return args
}

/** Legacy fluent error text: `ffmpeg exited with code <n>: <extractError(last 100 stderr lines)>`, `ffmpeg was killed with signal <signal>`, or null on success. */
export function fluentErrorMessage(result: FfmpegResult, stderrLines: string[]): string | null {
  if (result.signal) return `ffmpeg was killed with signal ${result.signal}`
  if (result.code === 0) return null
  return `ffmpeg exited with code ${result.code}: ${extractError(stderrLines)}`
}

const FLUENT_STDERR_LINES = 100 // fluent's default `stdoutLines`, which also sizes its stderr ring

/** Runs ffmpeg keeping the stderr lines fluent hands to its 'end' and 'error' events; `onLine` also gets each one. */
export async function runWithStderr(runner: FfmpegRunner, args: string[], opts: Omit<FfmpegRunOptions, 'onStderrLine'>, onLine?: (line: string) => void): Promise<{ result: FfmpegResult; stderr: string[] }> {
  const stderr: string[] = []
  const result = await runner.ffmpeg(args, {
    ...opts,
    onStderrLine: (line) => {
      stderr.push(line)
      if (stderr.length > FLUENT_STDERR_LINES) stderr.shift()
      onLine?.(line)
    }
  })
  return { result, stderr }
}

// ffmpeg 5 and 6.0 (which adds a `[out#0/mp4 @ 0x...] ` prefix) exit with code 0 when the disk fills up while it finishes the output: only these stderr lines tell that the file is cut off.
const WRITE_FAILED = /^(\[[^\]]*\] )?(Error writing trailer|Error closing file|av_interleaved_write_frame\(\): )/
/** The stderr line that tells the output is cut off, or null. */
export const writeFailure = (stderr: string[]): string | null => stderr.find((line) => WRITE_FAILED.test(line)) ?? null

/**
 * Legacy `addCoverAndMetadataToFile`: write a temp file next to the original, then put it in the original's place. The original is only ever
 * replaced by a rename of a complete file (`replaceOriginal`), and an abort no longer matters once ffmpeg has exited. Rejects `Error('FFMPEG_CANCELED')` when the runner killed it,
 * `Error(fluentErrorMessage)` on failure (also a SIGKILL from outside, `porting/media-tools.md`). `durationSeconds` turns progress seconds into the percent legacy's callback gets.
 */
export async function embedFile(runner: FfmpegRunner, input: EmbedInput, durationSeconds: number, onPercent: ((percent: number) => void) | null, signal?: AbortSignal): Promise<void> {
  const tempFilePath = freePath(embedTempPath(input.audioFilePath)) // a library file of that name is not ours to overwrite
  let result: FfmpegResult
  let stderr: string[]
  try {
    ;({ result, stderr } = await runWithStderr(runner, embedArgs(input, tempFilePath), {
      signal,
      onStart: (commandLine) => logger.debug('[ffmpegHelpers] Spawned Ffmpeg with command: ' + commandLine),
      onProgress: (progress) => {
        const percent = (progress.seconds / durationSeconds) * 100
        if (!onPercent || !percent || !Number.isFinite(percent)) return // a stored duration of 0 gives Infinity
        logger.debug(`[ffmpegHelpers] Progress: ${percent}%`)
        onPercent(percent)
      }
    }))
  } catch (error) {
    // fluent's 'error' for a spawn failure
    logger.error('Error adding cover image and metadata:', error)
    await removeTemp(tempFilePath)
    throw error
  }

  const message = fluentErrorMessage(result, stderr) ?? writeFailure(stderr)
  if (result.killed) {
    logger.info(`[ffmpegHelpers] addCoverAndMetadataToFile Killed by User`)
    await removeTemp(tempFilePath)
    throw new Error('FFMPEG_CANCELED')
  }
  if (message) {
    const err = new Error(message)
    logger.error('Error adding cover image and metadata:', err)
    logger.error('ffmpeg stdout:', '')
    logger.error('ffmpeg stderr:', stderr.join('\n'))
    await removeTemp(tempFilePath)
    throw err
  }

  logger.debug('[ffmpegHelpers] ffmpeg stdout:', '')
  logger.debug('[ffmpegHelpers] ffmpeg stderr:', stderr.join('\n'))
  logger.debug('[ffmpegHelpers] Moving temp file to audio file path:', `"${tempFilePath}"`, '->', `"${input.audioFilePath}"`)
  try {
    await replaceOriginal(tempFilePath, input.audioFilePath)
  } catch (error) {
    logger.error(`[ffmpegHelpers] Failed to move temp file to audio file path: "${tempFilePath}" -> "${input.audioFilePath}"`, error)
    // Some network mounts remove the target before they rename: without the original the temp file is the only copy.
    const originalExists = await stat(input.audioFilePath).then(
      () => true,
      () => false
    )
    if (originalExists) await removeTemp(tempFilePath)
    else logger.error(`[ffmpegHelpers] "${input.audioFilePath}" cannot be read, its audio is kept in "${tempFilePath}"`)
    throw error
  }
}

/** The next embed would not reuse a leftover (`freePath`), so they would pile up. */
const removeTemp = (path: string) => rm(path, { force: true }).catch((error) => logger.error(`[ffmpegHelpers] Failed to remove temp file "${path}"`, error))

export type MergeTrack = ConcatTrack & { metadata: { path: string; ext: string } }

/** The arguments legacy's `mergeAudioFiles` fluent command runs. `options` must come from `validateEncodeOptions`. */
export function mergeArgs(input: { tracks: MergeTrack[]; concatFilePath: string | null; outputFilePath: string; options: EncodeOptions }): string[] {
  const { tracks, concatFilePath, outputFilePath, options } = input
  const args: string[] = []
  if (concatFilePath) args.push('-safe', '0', '-f', 'concat', '-i', concatFilePath)
  else {
    if (tracks[0]!.metadata.ext.toLowerCase() === '.m4b') args.push('-f', 'mp4')
    args.push('-i', tracks[0]!.metadata.path)
  }
  args.push('-y', '-f', 'mp4', '-map', '0:a', '-acodec', options.codec, '-ac', options.channels, '-b:a', options.bitrate, outputFilePath)
  return args
}

/** Legacy `mergeAudioFiles`: always encodes. Rejects as `embedFile` does; the concat list is removed either way. */
export async function mergeAudioFiles(runner: FfmpegRunner, tracks: MergeTrack[], duration: number, itemCachePath: string, outputFilePath: string, options: EncodeOptions, onPercent: ((percent: number) => void) | null, signal?: AbortSignal): Promise<void> {
  const concatFilePath = tracks.length > 1 ? join(itemCachePath, 'files.txt') : null
  if (concatFilePath && (await writeConcatFile(tracks, concatFilePath)) === null) throw new Error('Failed to write concat file')

  let result: FfmpegResult
  let stderr: string[]
  try {
    ;({ result, stderr } = await runWithStderr(runner, mergeArgs({ tracks, concatFilePath, outputFilePath, options }), {
      signal,
      onStart: (commandLine) => logger.debug(`[ffmpegHelpers] Merge Audio Files ffmpeg command: ${commandLine}`),
      onProgress: (progress) => {
        if (onPercent && duration) onPercent((progress.seconds / duration) * 100)
      }
    }))
  } catch (error) {
    // fluent's 'error' for a spawn failure
    logger.error(`[ffmpegHelpers] Merge Audio Files Error ${error}`)
    throw error
  } finally {
    if (concatFilePath) await rm(concatFilePath, { force: true })
  }

  if (result.killed) {
    logger.info(`[ffmpegHelpers] Merge Audio Files Killed by User`)
    throw new Error('FFMPEG_CANCELED')
  }
  const message = fluentErrorMessage(result, stderr)
  if (message) {
    const err = new Error(message)
    logger.error(`[ffmpegHelpers] Merge Audio Files Error ${err}`)
    logger.error('ffmpeg stdout:', '')
    logger.error('ffmpeg stderr:', stderr.join('\n'))
    throw err
  }
  logger.debug('[ffmpegHelpers] ffmpeg stdout:', '')
  logger.debug('[ffmpegHelpers] ffmpeg stderr:', stderr.join('\n'))
  logger.debug(`[ffmpegHelpers] Audio Files Merged Successfully`)
}

const MIME_TYPES_TO_FORCE_AAC = ['FLAC', 'OPUS', 'WMA', 'AIFF', 'WEBM', 'WEBMA', 'AWB', 'CAF'].map((format) => AUDIO_MIME_TYPES[format]!)
const CODECS_TO_FORCE_AAC = ['alac', 'ac3', 'eac3', 'opus']

/** Whether a stream's audio is copied or encoded, by its first track (legacy `Stream.mimeTypesToForceAAC`, `codecsToForceAAC`). */
export const streamAudioCodec = (forceAAC: boolean, mimeType: string | null, codec: string | null): 'copy' | 'aac' =>
  forceAAC || MIME_TYPES_TO_FORCE_AAC.includes(mimeType ?? '') || CODECS_TO_FORCE_AAC.includes(codec ?? '') ? 'aac' : 'copy'

export interface StreamArgsInput {
  concatFilePath: string
  /** Where the transcode begins, seconds into the book. */
  adjustedStartTime: number
  /** The start time of the concat list's first track. */
  trackStartTime: number
  isDev: boolean
  audioCodec: 'copy' | 'aac'
  firstTrack: { codec: string | null; bitRate: number | null; channels: number | null } | null
  segmentStartNumber: number
  streamPath: string
  finalPlaylistPath: string
}

/** The arguments legacy's `Stream.start` fluent command runs. */
export function streamArgs(input: StreamArgsInput): string[] {
  const { adjustedStartTime, audioCodec, firstTrack } = input
  // seek_timestamp: `-ss` is an actual timestamp, not offset by the start time of the file (https://github.com/advplyr/audiobookshelf/issues/116)
  const args = ['-seek_timestamp', '1', '-f', 'concat', '-safe', '0']
  if (adjustedStartTime > 0) {
    // Issues using exact fractional seconds i.e. 29.49814 - changing to 29.5s
    args.push('-ss', `${Math.round((adjustedStartTime - input.trackStartTime) * 10) / 10}s`, '-noaccurate_seek')
  }
  args.push('-i', input.concatFilePath, '-y', '-loglevel', input.isDev ? 'warning' : 'error', '-map', '0:a', '-c:a', audioCodec)
  // ac3/eac3 needs the bitrate and channels to avoid ffmpeg errors
  if (firstTrack && ['ac3', 'eac3'].includes(firstTrack.codec ?? '') && firstTrack.bitRate && firstTrack.channels) args.push('-b:a', String(firstTrack.bitRate), '-ac', String(firstTrack.channels))
  args.push('-f', 'hls', '-copyts', '-avoid_negative_ts', 'make_non_negative', '-max_delay', '5000000', '-max_muxing_queue_size', '2048')
  args.push('-hls_time', '6', '-hls_segment_type', 'mpegts', '-start_number', String(input.segmentStartNumber), '-hls_playlist_type', 'vod', '-hls_list_size', '0', '-hls_allow_cache', '0')
  args.push('-hls_segment_filename', join(input.streamPath, 'output-%d.ts'), input.finalPlaylistPath)
  return args
}
