import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Library and folder ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const folderOf = (mediaType: string) =>
  db.query<{ library: string; folder: string }, [string]>('SELECT l.id AS library, f.id AS folder FROM libraries l JOIN libraryFolders f ON f.libraryId = l.id WHERE l.mediaType = ?').get(mediaType)!
const books = folderOf('book')
const podcasts = folderOf('podcast')
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
type Multipart = NonNullable<ContractCase['multipart']>
const twoFiles: Multipart['files'] = [
  { field: '0', filename: 'a.mp3', content: 'first uploaded file' },
  { field: '1', filename: 'b.mp3', content: 'second uploaded file' }
]
const upload = (fields: Record<string, string>, files: Multipart['files'] = twoFiles): Multipart => ({ fields, files })
const toBooks = (extra: Record<string, string>) => ({ library: books.library, folder: books.folder, ...extra })
const UPLOADED = ['<MEDIA>/books/Uploaded Author/Uploaded Title/a.mp3', '<MEDIA>/books/Uploaded Author/Uploaded Title/b.mp3']

export const cases: ContractCase[] = [
  {
    name: 'upload: two files to a new author/title folder as admin',
    method: 'POST',
    path: '/api/upload',
    as: 'admin',
    multipart: upload(toBooks({ title: 'Uploaded Title', author: 'Uploaded Author' })),
    mutates: true,
    files: UPLOADED
  },
  {
    name: 'upload: with a series folder as root',
    method: 'POST',
    path: '/api/upload',
    as: 'root',
    multipart: upload(toBooks({ title: 'Uploaded Title', author: 'Uploaded Author', series: 'Uploaded Series' })),
    mutates: true,
    files: ['<MEDIA>/books/Uploaded Author/Uploaded Series/Uploaded Title/a.mp3', '<MEDIA>/books/Uploaded Author/Uploaded Series/Uploaded Title/b.mp3']
  },
  {
    name: 'upload: title only to the podcast library as root (author and series ignored)',
    method: 'POST',
    path: '/api/upload',
    as: 'root',
    multipart: upload({ library: podcasts.library, folder: podcasts.folder, title: 'Uploaded Podcast', author: 'Ignored', series: 'Ignored' }),
    mutates: true,
    files: ['<MEDIA>/podcasts/Uploaded Podcast/a.mp3', '<MEDIA>/podcasts/Ignored/Uploaded Podcast/a.mp3']
  },
  {
    name: 'upload: a new file into an existing item folder as admin',
    method: 'POST',
    path: '/api/upload',
    as: 'admin',
    multipart: upload(toBooks({ title: 'Book Solo', author: 'Author Two' }), [{ field: '0', filename: 'extra.mp3', content: 'extra' }]),
    mutates: true,
    files: ['<MEDIA>/books/Author Two/Book Solo/extra.mp3', '<MEDIA>/books/Author Two/Book Solo/book.m4b']
  },
  {
    name: 'upload: overwrite an existing file as root',
    method: 'POST',
    path: '/api/upload',
    as: 'root',
    multipart: upload(toBooks({ title: 'Book Solo', author: 'Author Two', overwrite: '1' }), [{ field: '0', filename: 'book.m4b', content: 'replaced' }]),
    mutates: true,
    files: ['<MEDIA>/books/Author Two/Book Solo/book.m4b']
  },
  // Nothing is written by the cases below (the 409s roll back or never create anything).
  { name: 'upload: as guest (403)', method: 'POST', path: '/api/upload', as: 'guest', multipart: upload(toBooks({ title: 'Uploaded Title' })) },
  { name: 'upload: as user without upload permission (403)', method: 'POST', path: '/api/upload', as: 'user', multipart: upload(toBooks({ title: 'Uploaded Title' })) },
  { name: 'upload: as anon (401)', method: 'POST', path: '/api/upload', as: 'anon', multipart: upload(toBooks({ title: 'Uploaded Title' })) },
  { name: 'upload: an existing file without overwrite as admin (409)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Book Solo', author: 'Author Two' }), [{ field: '0', filename: 'book.m4b', content: 'x' }]) },
  { name: 'upload: overwrite without delete permission as admin (403)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Book Solo', author: 'Author Two', overwrite: 'true' }), [{ field: '0', filename: 'book.m4b', content: 'x' }]) },
  { name: 'upload: inside an existing item as admin (409, library item exists)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Nested', author: 'Author Two', series: 'Book Solo' })) },
  { name: 'upload: the same file name twice as admin (409)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Dupes' }), [{ field: '0', filename: 'a.mp3', content: '1' }, { field: '1', filename: 'A.MP3', content: '2' }]) },
  { name: 'upload: a title that sanitizes to nothing as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: '..' })) },
  { name: 'upload: a file name that sanitizes to nothing as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Bad Names' }), [{ field: '0', filename: '***', content: 'x' }]) },
  { name: 'upload: no title as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ library: books.library, folder: books.folder }) },
  { name: 'upload: no library as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ folder: books.folder, title: 'Uploaded Title' }) },
  { name: 'upload: no folder as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ library: books.library, title: 'Uploaded Title' }) },
  { name: 'upload: unknown library as admin (404)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ library: unknown, folder: books.folder, title: 'Uploaded Title' }) },
  { name: 'upload: unknown folder as admin (404)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ library: books.library, folder: unknown, title: 'Uploaded Title' }) },
  { name: 'upload: folder of another library as admin (404)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload({ library: books.library, folder: podcasts.folder, title: 'Uploaded Title' }) },
  { name: 'upload: no files as admin (400)', method: 'POST', path: '/api/upload', as: 'admin', multipart: upload(toBooks({ title: 'Uploaded Title' }), []) },
  { name: 'upload: a JSON body as admin (400, no files)', method: 'POST', path: '/api/upload', as: 'admin', body: toBooks({ title: 'Uploaded Title' }) }
]
