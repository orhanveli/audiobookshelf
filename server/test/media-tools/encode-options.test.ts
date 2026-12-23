import { describe, expect, test } from 'bun:test'
import { type EncodeOptions, validateEncodeOptions } from '../../src/media-tools/encode-options'

const defaults: EncodeOptions = { bitrate: '128k', codec: 'aac', channels: '2' }

describe('validateEncodeOptions', () => {
  test.each<[Record<string, unknown>, EncodeOptions]>([
    [{}, defaults],
    [{ bitrate: '', codec: '', channels: '' }, defaults],
    [
      { bitrate: '64k', codec: 'opus', channels: '1' },
      { bitrate: '64k', codec: 'opus', channels: '1' }
    ],
    [{ codec: 'libfdk_aac' }, { ...defaults, codec: 'libfdk_aac' }],
    [{ codec: 'copy' }, { ...defaults, codec: 'copy' }],
    [{ bitrate: '1.5M' }, { ...defaults, bitrate: '1.5M' }],
    [{ bitrate: '96000' }, { ...defaults, bitrate: '96000' }],
    // Legacy's template literal turns a one-element array into its string.
    [{ codec: ['aac'] }, defaults]
  ])('%j is accepted', (options, expected) => {
    expect(validateEncodeOptions(options)).toEqual(expected)
  })

  test.each<[Record<string, unknown>]>([[{ codec: 'aac -y /tmp/x' }], [{ codec: '-f' }], [{ codec: 'a;b' }], [{ codec: 'aac\n' }], [{ codec: ['a', 'b'] }], [{ codec: [] }], [{ codec: { x: '1' } }], [{ bitrate: '128k -y' }], [{ bitrate: '-1' }], [{ bitrate: ['1', '2'] }], [{ channels: '2 -y' }], [{ channels: '-2' }], [{ channels: '123' }], [{ channels: { a: '1' } }]])(
    '%j is rejected',
    (options) => {
      expect(validateEncodeOptions(options)).toBeNull()
    }
  )
})
