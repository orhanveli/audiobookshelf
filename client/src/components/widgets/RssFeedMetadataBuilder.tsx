import { useState } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import { Checkbox } from '../ui/Checkbox'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'

/** The `metadataDetails` body of `POST /api/feeds/:type/:id/open`. */
export interface RssFeedMetadataDetails {
  preventIndexing: boolean
  ownerName: string
  ownerEmail: string
}

const tabActive = 'text-white bg-bg hover:bg-bg/60 border-b-bg'
const tabInactive = 'text-gray-400 hover:text-gray-300 bg-primary/70 hover:bg-primary/60'

/** Legacy `widgets/RssFeedMetadataBuilder.vue`: General / Advanced tabs over the feed's metadata details. */
export function RssFeedMetadataBuilder({ value, onChange }: { value: RssFeedMetadataDetails; onChange: (value: RssFeedMetadataDetails) => void }) {
  const strings = useStrings()
  const [showAdvancedView, setShowAdvancedView] = useState(false)
  const preventIndexing = (
    <div className="grow pt-2 mb-2">
      <Checkbox value={value.preventIndexing} onChange={(v) => onChange({ ...value, preventIndexing: v })} label={strings.LabelPreventIndexing} checkboxBg="primary" borderColor="gray-600" labelClass="pl-2" />
    </div>
  )

  return (
    <div className="w-full py-2">
      <div className="flex -mb-px">
        <div className={cn('w-1/2 h-6 rounded-tl-md relative border border-black-200 flex items-center justify-center cursor-pointer', !showAdvancedView ? tabActive : tabInactive)} onClick={() => setShowAdvancedView(false)}>
          <p className="text-sm">{strings.HeaderRSSFeedGeneral}</p>
        </div>
        <div className={cn('w-1/2 h-6 rounded-tr-md relative border border-black-200 flex items-center justify-center -ml-px cursor-pointer', showAdvancedView ? tabActive : tabInactive)} onClick={() => setShowAdvancedView(true)}>
          <p className="text-sm">{strings.HeaderAdvanced}</p>
        </div>
      </div>
      <div className="px-2 py-4 md:p-4 border border-black-200 rounded-b-md mr-px" style={{ minHeight: '200px' }}>
        {preventIndexing}
        {showAdvancedView && (
          <>
            <div className="w-full relative mb-1">
              <TextInputWithLabel value={value.ownerName} onChange={(v) => onChange({ ...value, ownerName: v })} label={strings.LabelRSSFeedCustomOwnerName} />
            </div>
            <div className="w-full relative mb-1">
              <TextInputWithLabel value={value.ownerEmail} onChange={(v) => onChange({ ...value, ownerEmail: v })} label={strings.LabelRSSFeedCustomOwnerEmail} />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
