import { fluentError, type FfmpegRunner } from '../media/ffmpeg'
import { logger } from './logger'

/**
 * Legacy `ffmpegHelpers.resizeImage` (`utils/ffmpegHelpers.js:78-97`): fluent-ffmpeg's `ffmpeg -i <input> -y -vf scale=<w>:<h> <output>`,
 * `-1` for a missing dimension; ffmpeg picks the output format from the extension. Runs through the `FfmpegRunner`. Resolves false when ffmpeg fails.
 */
export async function resizeImage(input: string, output: string, width: number, height: number | null | undefined, runner: FfmpegRunner): Promise<boolean> {
  try {
    const result = await runner.ffmpeg(['-i', input, '-y', '-vf', `scale=${width || -1}:${height || -1}`, output], {
      onStart: (commandLine) => logger.debug(`[FfmpegHelpers] Resize Image Cmd: ${commandLine}`)
    })
    if (result.killed || result.code !== 0) {
      // Legacy `${err} ${stdout} ${stderr}`: ffmpeg writes nothing to stdout, hence the two spaces
      logger.error(`[FfmpegHelpers] Resize Image Error ${fluentError(result)}  ${result.stderrTail.join('\n')}`)
      return false
    }
  } catch (error) {
    logger.error(`[FfmpegHelpers] Resize Image Error ${error}`)
    return false
  }
  logger.debug(`[FfmpegHelpers] Image resized Successfully`)
  return true
}
