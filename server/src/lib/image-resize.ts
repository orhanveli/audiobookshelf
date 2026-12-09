import { logger } from './logger'

/**
 * Legacy `ffmpegHelpers.resizeImage` (`utils/ffmpegHelpers.js:78-97`): fluent-ffmpeg's `ffmpeg -i <input> -y -vf scale=<w>:<h> <output>`,
 * `-1` for a missing dimension; ffmpeg picks the output format from the extension. Resolves false when ffmpeg fails.
 */
export async function resizeImage(input: string, output: string, width: number, height?: number | null, ffmpegPath = 'ffmpeg'): Promise<boolean> {
  const args = [ffmpegPath, '-i', input, '-y', '-vf', `scale=${width || -1}:${height || -1}`, output]
  logger.debug(`[FfmpegHelpers] Resize Image Cmd: ${args.join(' ')}`)
  try {
    const proc = Bun.spawn(args, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    if (code !== 0) {
      logger.error(`[FfmpegHelpers] Resize Image Error ffmpeg exited with code ${code} ${stdout} ${stderr}`)
      return false
    }
  } catch (error) {
    logger.error(`[FfmpegHelpers] Resize Image Error ${error}`)
    return false
  }
  logger.debug(`[FfmpegHelpers] Image resized Successfully`)
  return true
}
