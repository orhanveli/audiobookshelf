import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Item ids and library file inos come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const ino = (title: string, filename: string) =>
  db
    .query<{ ino: string }, [string, string]>("SELECT json_extract(j.value, '$.ino') AS ino FROM libraryItems li, json_each(li.libraryFiles) j WHERE li.title = ? AND json_extract(j.value, '$.metadata.filename') = ?")
    .get(title, filename)!.ino
const book1 = itemId('Book 1') // 01.mp3 + 02.mp3, tag `adult`
const podcast = itemId('Fixture Podcast') // in the library `restricted` cannot access
const solo = itemId('Book Solo') // a folder with book.m4b (chapters) and cover.jpg, explicit
const ebook = itemId('Ebook Only') // book.epub, the primary ebook
const mp3 = ino('Book 1', '01.mp3')
const m4b = ino('Book Solo', 'book.m4b')
const cover = ino('Book Solo', 'cover.jpg')
const epub = ino('Ebook Only', 'book.epub')
const ep1 = ino('Fixture Podcast', 'ep1.mp3')
db.close()

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1'
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1'
const STALE = 'Thu, 01 Jan 2015 00:00:00 GMT'
const XACCEL = { USE_X_ACCEL: '/protected' }

export const cases: ContractCase[] = [
  // GET /items/:id/download: every fixture item is a folder, so both are zips (the res.download branch is for single-file items).
  { name: 'items: download Book Solo as root (zip of one file)', method: 'GET', path: `/api/items/${solo}/download`, as: 'root' },
  { name: 'items: download Book 1 as user (zip of two files)', method: 'GET', path: `/api/items/${book1}/download`, as: 'user' },
  { name: 'items: download Ebook Only as guest', method: 'GET', path: `/api/items/${ebook}/download`, as: 'guest' },
  { name: 'items: download Book 1 as tagged (403)', method: 'GET', path: `/api/items/${book1}/download`, as: 'tagged' },
  { name: 'items: download Book Solo as guest (403, explicit)', method: 'GET', path: `/api/items/${solo}/download`, as: 'guest' },
  { name: 'items: download Book 1 as admin', method: 'GET', path: `/api/items/${book1}/download`, as: 'admin' },
  { name: 'items: download Book 1 as apikey', method: 'GET', path: `/api/items/${book1}/download`, as: 'apikey' },
  { name: 'items: download Book 1 as restricted', method: 'GET', path: `/api/items/${book1}/download`, as: 'restricted' },
  { name: 'items: download podcast as restricted (403, library)', method: 'GET', path: `/api/items/${podcast}/download`, as: 'restricted' },
  { name: 'items: download Book 1 as anon (401)', method: 'GET', path: `/api/items/${book1}/download`, as: 'anon' },

  // GET /items/:id/file/:fileid: res.sendFile with Range, conditional and HEAD handling.
  { name: 'items: file mp3 as user', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'user' },
  { name: 'items: file mp3 range 0-99 as user', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'user', headers: { range: 'bytes=0-99' } },
  { name: 'items: file mp3 range 100- as user', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'user', headers: { range: 'bytes=100-' } },
  { name: 'items: file mp3 range past the end as user (416)', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'user', headers: { range: 'bytes=99999999-' } },
  { name: 'items: file mp3 stale If-Range as user (200)', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'user', headers: { range: 'bytes=0-99', 'if-range': STALE } },
  { name: 'items: file mp3 HEAD as user', method: 'HEAD', path: `/api/items/${book1}/file/${mp3}`, as: 'user' },
  { name: 'items: file m4b as root', method: 'GET', path: `/api/items/${solo}/file/${m4b}`, as: 'root' },
  // The seek case: a range from the middle of the file.
  { name: 'items: file m4b mid-file range as root', method: 'GET', path: `/api/items/${solo}/file/${m4b}`, as: 'root', headers: { range: 'bytes=7000-7099' } },
  { name: 'items: file m4b open mid-file range as root', method: 'GET', path: `/api/items/${solo}/file/${m4b}`, as: 'root', headers: { range: 'bytes=7000-' } },
  { name: 'items: file m4b range past the end as root (416)', method: 'GET', path: `/api/items/${solo}/file/${m4b}`, as: 'root', headers: { range: 'bytes=99999999-' } },
  { name: 'items: file m4b stale If-Range as root (200)', method: 'GET', path: `/api/items/${solo}/file/${m4b}`, as: 'root', headers: { range: 'bytes=7000-7099', 'if-range': STALE } },
  { name: 'items: file m4b HEAD as root', method: 'HEAD', path: `/api/items/${solo}/file/${m4b}`, as: 'root' },
  { name: 'items: file cover.jpg as root', method: 'GET', path: `/api/items/${solo}/file/${cover}`, as: 'root' },
  { name: 'items: file unknown id as root (404)', method: 'GET', path: `/api/items/${solo}/file/1`, as: 'root' },
  { name: 'items: file on a hidden item as tagged (403)', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'tagged' },
  { name: 'items: file as anon (401)', method: 'GET', path: `/api/items/${book1}/file/${mp3}`, as: 'anon' },
  { name: 'items: file podcast episode as restricted (403, library)', method: 'GET', path: `/api/items/${podcast}/file/${ep1}`, as: 'restricted' },
  { name: 'items: file podcast episode as user', method: 'GET', path: `/api/items/${podcast}/file/${ep1}`, as: 'user', headers: { range: 'bytes=0-99' } },

  // GET /items/:id/file/:fileid/download: res.download with a callback (send's errors become 404 "File not found" / 500 "Download failed").
  { name: 'items: file download m4b desktop UA as root', method: 'GET', path: `/api/items/${solo}/file/${m4b}/download`, as: 'root', headers: { 'user-agent': DESKTOP_UA } },
  { name: 'items: file download m4b iPhone Safari UA as root (audio/m4b)', method: 'GET', path: `/api/items/${solo}/file/${m4b}/download`, as: 'root', headers: { 'user-agent': IPHONE_UA } },
  { name: 'items: file download m4b iPad UA as root (tablet, no workaround)', method: 'GET', path: `/api/items/${solo}/file/${m4b}/download`, as: 'root', headers: { 'user-agent': IPAD_UA } },
  { name: 'items: file download mp3 iPhone Safari UA as user', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'user', headers: { 'user-agent': IPHONE_UA } },
  { name: 'items: file download mp3 range as user', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'user', headers: { range: 'bytes=0-99' } },
  { name: 'items: file download mp3 range past the end as user (500 Download failed)', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'user', headers: { range: 'bytes=99999999-' } },
  { name: 'items: file download mp3 If-Match mismatch as user (500 Download failed)', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'user', headers: { 'if-match': '"nope"' } },
  { name: 'items: file download cover.jpg as root', method: 'GET', path: `/api/items/${solo}/file/${cover}/download`, as: 'root' },
  { name: 'items: file download unknown id as root (404)', method: 'GET', path: `/api/items/${solo}/file/1/download`, as: 'root' },
  ...(['admin', 'guest', 'restricted', 'apikey'] as const).map(
    (as): ContractCase => ({ name: `items: file download mp3 as ${as}`, method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as, headers: { range: 'bytes=0-99' } })
  ),
  { name: 'items: file download on a hidden item as tagged (403)', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'tagged' },
  { name: 'items: file download explicit item as guest (403)', method: 'GET', path: `/api/items/${solo}/file/${m4b}/download`, as: 'guest' },
  { name: 'items: file download podcast episode as restricted (403, library)', method: 'GET', path: `/api/items/${podcast}/file/${ep1}/download`, as: 'restricted' },
  { name: 'items: file download as anon (401)', method: 'GET', path: `/api/items/${book1}/file/${mp3}/download`, as: 'anon' },

  // GET /items/:id/ebook/:fileid? (the 200/206 epub bodies are in pending/items-ebook-content-disposition.ts)
  { name: 'items: ebook Ebook Only range past the end as user (500 Download failed)', method: 'GET', path: `/api/items/${ebook}/ebook`, as: 'user', headers: { range: 'bytes=99999999-' } },
  { name: 'items: ebook on an audio-only item as user (404)', method: 'GET', path: `/api/items/${book1}/ebook`, as: 'user' },
  { name: 'items: ebook with a non-ebook file id as root (400)', method: 'GET', path: `/api/items/${solo}/ebook/${cover}`, as: 'root' },
  { name: 'items: ebook with an unknown file id as user (404)', method: 'GET', path: `/api/items/${ebook}/ebook/1`, as: 'user' },
  { name: 'items: ebook on a hidden item as tagged (403)', method: 'GET', path: `/api/items/${book1}/ebook`, as: 'tagged' },
  { name: 'items: ebook by file id on a hidden item as tagged (403)', method: 'GET', path: `/api/items/${book1}/ebook/${mp3}`, as: 'tagged' },
  { name: 'items: ebook on a podcast as restricted (403, library)', method: 'GET', path: `/api/items/${podcast}/ebook`, as: 'restricted' },
  { name: 'items: ebook on a podcast as user (404)', method: 'GET', path: `/api/items/${podcast}/ebook`, as: 'user' },
  { name: 'items: ebook as anon (401)', method: 'GET', path: `/api/items/${ebook}/ebook`, as: 'anon' },

  // USE_X_ACCEL: 204 + X-Accel-Redirect where legacy checks global.XAccel (not on /download, which always streams the zip).
  ...[
    { name: 'items: file mp3 with X-Accel as user (204)', path: `/api/items/${book1}/file/${mp3}`, as: 'user' as const },
    { name: 'items: file download m4b with X-Accel as root (204)', path: `/api/items/${solo}/file/${m4b}/download`, as: 'root' as const },
    { name: 'items: ebook with X-Accel as user (204)', path: `/api/items/${ebook}/ebook`, as: 'user' as const },
    { name: 'items: ebook by file id with X-Accel as user (204)', path: `/api/items/${ebook}/ebook/${epub}`, as: 'user' as const },
    { name: 'items: download Book 1 with X-Accel as user (zip)', path: `/api/items/${book1}/download`, as: 'user' as const }
  ].map(
    (c): ContractCase => ({
      ...c,
      method: 'GET',
      env: XACCEL,
      pairGroup: 'items-files-xaccel',
      // The media root differs per server and follows the prefix with no separator, where the harness's path-boundary root
      // rewrite does not apply; the prefix and the encoded path below the root are still compared.
      headerMasks: { 'x-accel-redirect': '(?<=^/protected)/.+?/media(?=/books/)' }
    })
  )
]
