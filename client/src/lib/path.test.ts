import { posix } from 'node:path'
import { expect, test } from 'vitest'
import { extname } from './path'

test('extname matches Node path.posix.extname', () => {
  for (const p of ['a.mp3', 'dir/b.CBZ', 'a/b.c/d', '.hidden', 'dir/.hidden', 'a..', 'file.', '..', '.', 'a.b.c', 'x/y.tar.gz', 'a/b.txt/', 'noext', '', 'comic/001..jpg']) {
    expect(extname(p), p).toBe(posix.extname(p))
  }
})
