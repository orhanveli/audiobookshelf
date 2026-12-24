// Plan 3 media tools (MT4, `TranscodePort`): playback success cases that need a live ffmpeg transcode. The stream events are in `sockets/media-tools.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const solo = db.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Book Solo'").get()!.id
db.close()

const written = { 'last-modified': '.+' } // each server's own ffmpeg writes the file, maybe a second apart

export const cases: ContractCase[] = [
  {
    // No supportedMimeTypes and no forceDirectPlay: legacy starts an HLS transcode (playMethod 1, one m3u8 track).
    name: 'play: start transcode on Book Solo as user',
    method: 'POST',
    path: `/api/items/${solo}/play`,
    as: 'user',
    body: { deviceInfo: { deviceId: 'contract-device' }, mediaPlayer: 'html5' },
    mutates: true,
    pairGroup: 'play-transcode',
    capture: { sid: '/id' },
    allow: ['/id', '/serverVersion' /* 2.38.0 vs 2.39.0 */, '/deviceInfo/clientVersion' /* defaults to the server version */, '/startedAt', '/updatedAt', '/date', '/dayOfWeek', '/audioTracks/0/contentUrl' /* /hls/<session id>/output.m3u8 */]
  },
  // Transcode sessions redirect the old android track request to the HLS playlist.
  { name: 'play: public track of a transcode session redirects to hls', method: 'GET', path: '/public/session/{{var:sid}}/track/1', as: 'anon', mutates: true, pairGroup: 'play-transcode', headerMasks: { location: '[0-9a-f-]{36}' /* session id */ }, bodyMasks: ['[0-9a-f-]{36}' /* the same id in the body */] },

  // `/hls/:stream/:file` on the live stream the transcode above opened (A4.4).
  { name: 'hls: live stream playlist', method: 'GET', path: '/hls/{{var:sid}}/output.m3u8', as: 'anon', mutates: true, pairGroup: 'play-transcode', headerMasks: written },
  { name: 'hls: live stream segment', method: 'GET', path: '/hls/{{var:sid}}/output-0.ts', as: 'anon', mutates: true, pairGroup: 'play-transcode', headerMasks: written },
  // A segment far past what ffmpeg has written: 404, and legacy emits `stream_reset` (not visible to the harness) when the
  // stream decides to restart at that segment's time.
  { name: 'hls: live stream missing segment (404)', method: 'GET', path: '/hls/{{var:sid}}/output-999.ts', as: 'anon', mutates: true, pairGroup: 'play-transcode' },
  { name: 'hls: live stream traversal (400)', method: 'GET', path: '/hls/{{var:sid}}/..%2F..%2Fconfig%2Fabsdatabase.sqlite', as: 'anon', mutates: true, pairGroup: 'play-transcode' },
  { name: 'hls: live stream bad extension (400)', method: 'GET', path: '/hls/{{var:sid}}/output.mp3', as: 'anon', mutates: true, pairGroup: 'play-transcode' }
]
