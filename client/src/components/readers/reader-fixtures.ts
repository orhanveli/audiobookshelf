import type { LibraryItem } from '@/api/types/library-item'
import type { User } from '@/api/types/user'

/** A book whose ebook file has `format`; `libraryFiles` holds a supplementary `extra.<ext>` with ino `sup1`. */
export function ebookItem(format: string | null, supplementaryExt = '.pdf'): LibraryItem {
  return {
    id: 'li1',
    libraryId: 'lib1',
    mediaType: 'book',
    media: { metadata: { title: 'A Book', authorName: 'An Author' }, ebookFile: format === null ? null : { ino: 'e1', ebookFormat: format, metadata: { ext: '.' + format } } },
    libraryFiles: [{ ino: 'sup1', fileType: 'ebook', metadata: { ext: supplementaryExt, path: '/x/extra' + supplementaryExt } }]
  } as unknown as LibraryItem
}

/** A signed-in user whose progress on `li1` has `ebookLocation`. */
export function userWithLocation(ebookLocation: string | null): User {
  return { id: 'u1', mediaProgress: ebookLocation === null ? [] : [{ id: 'p1', libraryItemId: 'li1', ebookLocation }] } as unknown as User
}
