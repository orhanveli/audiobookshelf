import { supplant, useStrings } from '@/lib/i18n'
import './search-cards.css'

/** Legacy `cards/TagSearchCard.vue` (global search result). */
export function TagSearchCard({ tag, numItems }: { tag: string; numItems?: number }) {
  const strings = useStrings()
  return (
    <div className="flex h-full px-1 overflow-hidden">
      <div className="w-10 h-10 flex items-center justify-center">
        <span className="material-symbols text-2xl text-gray-200">local_offer</span>
      </div>
      <div className="grow px-2 tagSearchCardContent h-full">
        <p className="truncate text-sm">{tag}</p>
        <p className="text-xs text-gray-400">{supplant(strings.LabelXItems, [numItems])}</p>
      </div>
    </div>
  )
}
