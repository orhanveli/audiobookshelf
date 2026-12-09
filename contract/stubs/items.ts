import { readFileSync } from 'node:fs'
import path from 'node:path'

// Remote images for `POST /api/items/:id/cover` with a `url` (CoverManager.downloadCoverFromUrlNew).
const coverJpg = readFileSync(path.resolve(import.meta.dir, '../fixtures/media/books/Author Two/Book Solo/cover.jpg'))

export const routes = {
  'GET /items/cover.jpg': () => new Response(coverJpg, { headers: { 'content-type': 'image/jpeg' } }),
  // `POST /api/authors/:id/image` (AuthorFinder.saveAuthorImage): the extension of the url names the file, the bytes are not checked
  'GET /items/author.jpg': () => new Response(coverJpg, { headers: { 'content-type': 'image/jpeg' } }),
  'GET /items/author.png': () => new Response(coverJpg, { headers: { 'content-type': 'image/png' } }),
  // An image content type whose bytes are not an image: legacy writes it, then `checkFileIsValidImage` refuses it
  'GET /items/not-an-image.jpg': () => new Response('plain text', { headers: { 'content-type': 'image/jpeg' } }),
  // Refused by `downloadImageFile`'s content type filter
  'GET /items/cover.svg': () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })
}
