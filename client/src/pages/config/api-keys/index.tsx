import { useState } from 'react'
import { addApiKeyToList, updateApiKeyInList } from '@/api/api-keys'
import type { ApiKey } from '@/api/types/config'
import { useAllUsers } from '@/api/users'
import { SettingsContent } from '@/components/app/SettingsContent'
import { ApiKeyCreatedModal } from '@/components/modals/ApiKeyCreatedModal'
import { ApiKeyModal } from '@/components/modals/ApiKeyModal'
import { ApiKeysTable } from '@/components/tables/ApiKeysTable'
import { Btn } from '@/components/ui/Btn'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStrings } from '@/lib/i18n'

/** Legacy `pages/config/api-keys/index.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const { data: users = [], isLoading: loadingUsers } = useAllUsers()
  const [selectedApiKey, setSelectedApiKey] = useState<ApiKey | null>(null)
  const [showApiKeyModal, setShowApiKeyModal] = useState(false)
  const [showApiKeyCreatedModal, setShowApiKeyCreatedModal] = useState(false)
  const [numApiKeys, setNumApiKeys] = useState(0)

  const show = (apiKey: ApiKey | null) => {
    setSelectedApiKey(apiKey)
    setShowApiKeyModal(true)
  }

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderApiKeys}
        headerItems={
          <>
            {numApiKeys > 0 && (
              <div className="mx-2 px-1.5 rounded-lg bg-primary/50 text-gray-300/90 text-sm inline-flex items-center justify-center">
                <span>{numApiKeys}</span>
              </div>
            )}
            <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
              <a href="https://audiobookshelf.org/docs/documentation/server-management/api-keys" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
                <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
              </a>
            </Tooltip>
            <div className="grow" />
            <Btn color="bg-primary" disabled={loadingUsers || users.length === 0} small onClick={() => show(null)}>
              {strings.ButtonAddApiKey}
            </Btn>
          </>
        }
      >
        <ApiKeysTable onEdit={show} onNumApiKeys={setNumApiKeys} />
      </SettingsContent>
      <ApiKeyModal
        open={showApiKeyModal}
        onOpenChange={setShowApiKeyModal}
        apiKey={selectedApiKey}
        users={users}
        onCreated={(apiKey) => {
          // The secret lives only in this component's state while the created modal is open.
          setSelectedApiKey(apiKey)
          setShowApiKeyCreatedModal(true)
          addApiKeyToList({ ...apiKey, apiKey: undefined })
        }}
        onUpdated={updateApiKeyInList}
      />
      <ApiKeyCreatedModal
        open={showApiKeyCreatedModal}
        onOpenChange={(open) => {
          setShowApiKeyCreatedModal(open)
          // Forget the secret once the modal is closed.
          if (!open) setSelectedApiKey(null)
        }}
        apiKey={selectedApiKey}
      />
    </div>
  )
}
