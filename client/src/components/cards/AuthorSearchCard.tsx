import type { Author } from '@/api/types/misc'
import { supplant, useStrings } from '@/lib/i18n'
import { AuthorImage } from '../covers/AuthorImage'
import './search-cards.css'

/** Legacy `cards/AuthorSearchCard.vue` (global search result; the search adds `numBooks`). */
export function AuthorSearchCard({ author }: { author: Author & { numBooks?: number } }) {
  const strings = useStrings()
  return (
    <div className="flex h-full px-1 overflow-hidden">
      <div className="overflow-hidden bg-primary rounded-sm" style={{ height: '50px', width: '40px' }}>
        <AuthorImage author={author} />
      </div>
      <div className="grow px-2 authorSearchCardContent h-full">
        <p className="truncate text-sm">{author.name}</p>
        <p className="text-xs text-gray-400">{supplant(strings.LabelXBooks, [author.numBooks])}</p>
      </div>
    </div>
  )
}
