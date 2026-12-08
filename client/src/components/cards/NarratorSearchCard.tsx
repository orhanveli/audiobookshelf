import { supplant, useStrings } from '@/lib/i18n'
import './search-cards.css'

/** Legacy `cards/NarratorSearchCard.vue` (global search result). */
export function NarratorSearchCard({ narrator, numBooks }: { narrator: string; numBooks?: number }) {
  const strings = useStrings()
  return (
    <div className="flex h-full px-1 overflow-hidden">
      <div className="w-10 h-10 flex items-center justify-center">
        <span className="material-symbols text-2xl text-gray-200">&#xe91f;</span>
      </div>
      <div className="grow px-2 narratorSearchCardContent h-full">
        <p className="truncate text-sm">{narrator}</p>
        <p className="text-xs text-gray-400">{supplant(strings.LabelXBooks, [numBooks])}</p>
      </div>
    </div>
  )
}
