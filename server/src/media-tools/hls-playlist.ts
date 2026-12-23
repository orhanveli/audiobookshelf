/** Legacy `utils/generators/hlsPlaylistGenerator.js`: the playlist of the whole book, written before any segment exists. */
export function hlsPlaylist(segmentName: string, duration: number, segmentLength: number, segmentType: 'mpegts' | 'fmp4'): string {
  const ext = segmentType === 'fmp4' ? 'm4s' : 'ts'
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-ALLOW-CACHE:NO', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD']
  if (segmentType === 'fmp4') lines.push('#EXT-X-MAP:URI="init.mp4"')
  const numSegments = Math.floor(duration / segmentLength)
  const lastSegment = duration - numSegments * segmentLength
  for (let i = 0; i < numSegments; i++) lines.push('#EXTINF:6,', `${segmentName}-${i}.${ext}`)
  if (lastSegment > 0) lines.push(`#EXTINF:${lastSegment},`, `${segmentName}-${numSegments}.${ext}`)
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n')
}
