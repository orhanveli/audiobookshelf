import { expect, test } from 'vitest'
import { sanitizeFilename, sanitizeHtml, sanitizeSlug } from './sanitize'

// Expected values were produced by running the legacy functions (legacy/client/plugins/init.client.js) in Node.
test('replaces the first colon only', () => {
  expect(sanitizeFilename('Book: Part 1: Two.m4b')).toBe('Book - Part 1 Two.m4b')
  expect(sanitizeFilename('Book: Part', '_')).toBe('Book_ Part')
})

test('reserved names, illegal and control characters', () => {
  expect(sanitizeFilename('con.txt')).toBe('')
  expect(sanitizeFilename('...')).toBe('')
  expect(sanitizeFilename('a/b?c<d>e\\f*g|h"i.mp3')).toBe('abcdefghi.mp3')
  expect(sanitizeFilename('a\u0001b\u0085c\nd\re  f. ')).toBe('abcde f')
})

test('a long name is trimmed to 255 bytes, in UTF-16 (legacy) and in UTF-8 (Linux), and keeps its extension', () => {
  const result = sanitizeFilename('é'.repeat(150) + '漢'.repeat(150) + '.epub')
  expect(result).toBe('é'.repeat(122) + '.epub')
  // Upstream #4121: 100 of these are 200 bytes in UTF-16 but 300 in UTF-8.
  expect(sanitizeFilename('漢'.repeat(100) + '.m4b')).toBe('漢'.repeat(83) + '.m4b')
  expect(sanitizeFilename('漢'.repeat(86))).toBe('漢'.repeat(85))
  // Everything after the last dot of a title counts as the extension: the whole name is cut, as on the server.
  expect(sanitizeFilename('Vol. 1 ' + '漢'.repeat(100))).toBe('Vol. 1 ' + '漢'.repeat(82))
})

test('non-string -> false', () => {
  expect(sanitizeFilename(null)).toBe(false)
})

test('sanitizeSlug', () => {
  expect(sanitizeSlug('  Héllo Wörld: A.B/C_d  ')).toBe('hello-world-a-b-c_d')
  expect(sanitizeSlug('')).toBe('')
  // Legacy's class ` -_` is a range that lets these through, and `?`, `#` or `%` in a slug breaks the feed's address.
  expect(sanitizeSlug('a?b#c%20d&e=f<g>"h\\i[j]')).toBe('abc20defghij')
  expect(sanitizeSlug('v1.2.3 (new)')).toBe('v1-2-3-new')
})

// P4-R11: changelog HTML (marked output of GitHub release notes) is sanitized before it is injected.
test('sanitizeHtml keeps release-note markup', () => {
  const html =
    '<h2 id="x">Added</h2><ul><li><strong>New</strong> <em>thing</em> in <a href="https://github.com/advplyr/audiobookshelf/pull/1" title="PR">#1</a></li></ul>' +
    '<ol><li>one</li></ol><p>Use <code>npm ci</code><br>then</p><pre><code class="language-sh">npm run dev\n</code></pre>' +
    '<blockquote><p>note</p></blockquote><table><thead><tr><th align="left">a</th></tr></thead><tbody><tr><td align="left">b</td></tr></tbody></table>' +
    '<p><del>old</del> <a href="#section">anchor</a> <a href="/relative">rel</a> <a href="mailto:a@b.example">mail</a></p><hr><h3>Fixed</h3>'
  expect(sanitizeHtml(html)).toBe(
    '<h2>Added</h2><ul><li><strong>New</strong> <em>thing</em> in <a href="https://github.com/advplyr/audiobookshelf/pull/1" title="PR">#1</a></li></ul>' +
      '<ol><li>one</li></ol><p>Use <code>npm ci</code><br>then</p><pre><code>npm run dev\n</code></pre>' +
      '<blockquote><p>note</p></blockquote><table><thead><tr><th align="left">a</th></tr></thead><tbody><tr><td align="left">b</td></tr></tbody></table>' +
      '<p><del>old</del> <a href="#section">anchor</a> <a href="/relative">rel</a> <a href="mailto:a@b.example">mail</a></p><hr><h3>Fixed</h3>'
  )
})

test('sanitizeHtml strips scripts, event handlers and script URLs', () => {
  expect(sanitizeHtml('<p>a<script>alert(1)</script>b</p>')).toBe('<p>ab</p>')
  expect(sanitizeHtml('<img src="x" onerror="alert(1)">')).toBe('<img src="x">')
  expect(sanitizeHtml('<a href="javascript:alert(1)" onclick="alert(2)">x</a>')).toBe('<a>x</a>')
  expect(sanitizeHtml('<a href=" JaVaScRiPt:alert(1)">x</a><a href="data:text/html,x">y</a>')).toBe('<a>x</a><a>y</a>')
  expect(sanitizeHtml('<img src="javascript:alert(1)">')).toBe('<img>')
  expect(sanitizeHtml('<iframe src="https://evil.example"></iframe><style>*{}</style><svg><script>alert(1)</script></svg>ok')).toBe('ok')
  expect(sanitizeHtml('<p style="color:red" class="x">t</p><form action="/x"><input name="a"></form>')).toBe('<p>t</p>')
  // Unknown elements are unwrapped: their text stays, their attributes go.
  expect(sanitizeHtml('<details open><summary onclick="x()">s</summary>body</details>')).toBe('sbody')
})
