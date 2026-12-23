import type { ContractCase } from '../src/types'

// `/hls` has no auth (legacy mounts HlsRouter without it). Without Plan 3's transcode port no stream is ever open, so every
// request is the stream-lookup 404, whatever the file; the live-stream cases are in p3-media-tools-playback.ts.
const unknown = '00000000-0000-4000-8000-000000000000'

export const cases: ContractCase[] = [
  { name: 'hls: unknown stream playlist as anon (404)', method: 'GET', path: `/hls/${unknown}/output.m3u8`, as: 'anon' },
  { name: 'hls: unknown stream playlist as user (404)', method: 'GET', path: `/hls/${unknown}/output.m3u8`, as: 'user' },
  { name: 'hls: unknown stream segment (404)', method: 'GET', path: `/hls/${unknown}/output-0.ts`, as: 'anon' },
  // The stream lookup comes first: a bad extension or a traversal is still 404 when the stream is not open.
  { name: 'hls: unknown stream, bad extension (404)', method: 'GET', path: `/hls/${unknown}/output.mp3`, as: 'anon' },
  { name: 'hls: unknown stream, traversal (404)', method: 'GET', path: `/hls/${unknown}/..%2F..%2Fconfig%2Fabsdatabase.sqlite`, as: 'anon' }
]
