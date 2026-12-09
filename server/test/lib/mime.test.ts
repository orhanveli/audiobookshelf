import { describe, expect, test } from 'bun:test'
import { getAudioMimeTypeFromExtname, mimeTypeOf } from '../../src/lib/mime'

// @ts-expect-error legacy CommonJS, no types
const legacyMime = (await import('../../../legacy/node_modules/mime')).default as { lookup(path: string): string; charsets: { lookup(type: string): string | undefined } }
// @ts-expect-error legacy CommonJS, no types
const { getAudioMimeTypeFromExtname: legacyAudio } = (await import('../../../legacy/server/utils/fileUtils')).default as { getAudioMimeTypeFromExtname(ext: string): string | null }

// What `send` puts in Content-Type (send/index.js `type()`).
const sendType = (path: string) => {
  const type = legacyMime.lookup(path)
  const charset = legacyMime.charsets.lookup(type)
  return type + (charset ? `; charset=${charset}` : '')
}

describe('mimeTypeOf', () => {
  test.each(['a.mp3', 'a.html', 'a.json', 'a.js', 'a.txt', 'a.jpg', 'a.JPEG', 'a.png', 'a.epub', 'a.pdf', 'a.cbz', 'a.m4b', 'a.xyz', 'noext', 'dir.d/noext', '/x/y.z/file.TXT', 'a.', '.hidden', 'C:\\x\\a.css'])(
    'same as send: %s',
    (path) => expect(mimeTypeOf(path)).toBe(sendType(path))
  )
  test('every extension mime 1.x knows', async () => {
    // @ts-expect-error legacy CommonJS, no types
    const all = (await import('../../../legacy/node_modules/mime')).default.types as Record<string, string>
    for (const ext of Object.keys(all)) expect([ext, mimeTypeOf(`x.${ext}`)]).toEqual([ext, sendType(`x.${ext}`)])
  })
  test('an inherited property name is not a type', () => expect(mimeTypeOf('a.constructor')).toBe('application/octet-stream'))
})

describe('getAudioMimeTypeFromExtname', () => {
  test.each(['.mp3', '.M4B', '.m4a', '.ogg', '.opus', '.flac', '.wma', '.aif', '.webm', '.mka', '.mpg', '.txt', '', '.', 'mp3', '.constructor', '.__proto__'])('same as legacy: %j', (ext) =>
    expect(getAudioMimeTypeFromExtname(ext)).toBe(legacyAudio(ext))
  )
  test('null and undefined', () => {
    expect(getAudioMimeTypeFromExtname(null)).toBeNull()
    expect(getAudioMimeTypeFromExtname(undefined)).toBeNull()
  })
})
