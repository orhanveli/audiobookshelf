import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { loadCustomProviders } from '@/api/metadata-utils'
import type { CustomMetadataProvider } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { AddCustomMetadataProviderModal } from '@/components/modals/AddCustomMetadataProviderModal'
import { CustomMetadataProviderTable } from '@/components/tables/CustomMetadataProviderTable'
import { Btn } from '@/components/ui/Btn'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'

/** Legacy `pages/config/item-metadata-utils/custom-metadata-providers.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const [showAddModal, setShowAddModal] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [providers, setProviders] = useState<CustomMetadataProvider[]>([])

  useEffect(() => {
    setProcessing(true)
    loadCustomProviders()
      .then(setProviders)
      .catch((error) => {
        console.error('Failed', error)
        toast.error(strings.ToastFailedToLoadData)
      })
      .finally(() => setProcessing(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="relative">
      <SettingsContent
        headerText={strings.HeaderCustomMetadataProviders}
        headerPrefix={
          <Link to="/config/item-metadata-utils" className="w-8 h-8 flex items-center justify-center rounded-full cursor-pointer hover:bg-white/10 text-center mr-2">
            <span className="material-symbols text-2xl">arrow_back</span>
          </Link>
        }
        headerItems={
          <>
            <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
              <a href="https://audiobookshelf.org/docs/documentation/community/community-providers" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
                <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
              </a>
            </Tooltip>
            <div className="grow" />
            <Btn color="bg-primary" small onClick={() => setShowAddModal(true)}>
              {strings.ButtonAdd}
            </Btn>
          </>
        }
      >
        <CustomMetadataProviderTable providers={providers} processing={processing} onProcessing={setProcessing} onRemoved={(id) => setProviders((list) => list.filter((p) => p.id !== id))} className="pt-2" />
        <AddCustomMetadataProviderModal open={showAddModal} onOpenChange={setShowAddModal} onAdded={(provider) => setProviders((list) => [...list, provider])} />
      </SettingsContent>
    </div>
  )
}
