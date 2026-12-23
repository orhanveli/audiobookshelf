export interface EncodeOptions {
  bitrate: string
  codec: string
  channels: string
}

const CODEC = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const BITRATE = /^\d+(\.\d+)?[kKmM]?$/
const CHANNELS = /^\d{1,2}$/

/**
 * The `encode-m4b` query as legacy's `mergeAudioFiles` reads it (empty values take its defaults, `String()` is its template literal).
 * Null when a value is not a plain codec name, bitrate or channel count: legacy puts any text into ffmpeg's arguments (`porting/media-tools.md`).
 */
export function validateEncodeOptions(options: Record<string, unknown>): EncodeOptions | null {
  const bitrate = String(options.bitrate || '128k')
  const codec = String(options.codec || 'aac')
  const channels = String(options.channels || 2)
  return BITRATE.test(bitrate) && CODEC.test(codec) && CHANNELS.test(channels) ? { bitrate, codec, channels } : null
}
