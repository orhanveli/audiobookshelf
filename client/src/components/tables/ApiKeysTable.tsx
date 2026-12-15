import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { removeApiKeyFromList, useApiKeys } from '@/api/api-keys'
import type { ApiKey } from '@/api/types/config'
import { cn } from '@/lib/cn'
import { formatJsDate, formatJsDatetime } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Tooltip } from '../ui/Tooltip'
import './ApiKeysTable.css'

/** Legacy `tables/ApiKeysTable.vue`; the list lives in the Query cache so the page can add and update rows. */
export function ApiKeysTable({ onEdit, onNumApiKeys }: { onEdit: (apiKey: ApiKey) => void; onNumApiKeys: (count: number) => void }) {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const { data: apiKeys = [] } = useApiKeys()
  const [isDeletingApiKey, setIsDeletingApiKey] = useState(false)
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat

  // Runs when the count changes, not when the parent passes a new callback.
  useEffect(() => onNumApiKeys(apiKeys.length), [apiKeys.length])

  const getExpiresAtText = (apiKey: ApiKey) => (new Date(apiKey.expiresAt as string).getTime() < Date.now() ? strings.LabelExpired : formatJsDatetime(new Date(apiKey.expiresAt as string), dateFormat, timeFormat))

  const deleteApiKey = async (apiKey: ApiKey) => {
    setIsDeletingApiKey(true)
    try {
      const data = await api.delete<{ error?: string } | null>(`/api/api-keys/${apiKey.id}`)
      if (data?.error) toast.error(data.error)
      else removeApiKeyFromList(apiKey.id)
    } catch (error) {
      console.error('Failed to delete apiKey', error)
      toast.error(strings.ToastFailedToDelete)
    }
    setIsDeletingApiKey(false)
  }

  const deleteApiKeyClick = (apiKey: ApiKey) => {
    if (isDeletingApiKey) return
    useUiStore.getState().showConfirm({ message: getString('MessageConfirmDeleteApiKey', [apiKey.name]), type: 'yesNo', callback: (confirmed) => confirmed && void deleteApiKey(apiKey) })
  }

  return (
    <div className="pt-2">
      <div className="text-center">
        {apiKeys.length > 0 ? (
          <table id="api-keys">
            <tbody>
              <tr>
                <th>{strings.LabelName}</th>
                <th className="w-44">{strings.LabelApiKeyUser}</th>
                <th className="w-32">{strings.LabelExpiresAt}</th>
                <th className="w-32">{strings.LabelCreatedAt}</th>
                <th className="w-32"></th>
              </tr>
              {apiKeys.map((apiKey) => (
                <tr key={apiKey.id} className={cn(!apiKey.isActive && 'bg-error/10!')}>
                  <td>
                    <div className="flex items-center">
                      <p className="pl-2 truncate">{apiKey.name}</p>
                    </div>
                  </td>
                  <td className="text-xs">
                    {apiKey.user ? (
                      <Link to="/config/users/$id" params={{ id: apiKey.user.id }} className="text-xs hover:underline">
                        {apiKey.user.username}
                      </Link>
                    ) : (
                      <p className="text-xs">Error</p>
                    )}
                  </td>
                  <td className="text-xs">
                    {apiKey.expiresAt ? (
                      <p className="text-xs" title={apiKey.expiresAt}>
                        {getExpiresAtText(apiKey)}
                      </p>
                    ) : (
                      <p className="text-xs">{strings.LabelExpiresNever}</p>
                    )}
                  </td>
                  <td className="text-xs font-mono">
                    <Tooltip direction="top" text={formatJsDatetime(new Date(apiKey.createdAt), dateFormat, timeFormat)}>
                      {formatJsDate(new Date(apiKey.createdAt), dateFormat)}
                    </Tooltip>
                  </td>
                  <td className="py-0">
                    <div className="w-full flex justify-left">
                      <div className="h-8 w-8 flex items-center justify-center text-white/50 hover:text-white/100 cursor-pointer" onClick={(e) => (e.stopPropagation(), onEdit(apiKey))}>
                        <button type="button" aria-label={strings.ButtonEdit} className="material-symbols text-base">
                          edit
                        </button>
                      </div>
                      <div className="h-8 w-8 flex items-center justify-center text-white/50 hover:text-error cursor-pointer" onClick={(e) => (e.stopPropagation(), deleteApiKeyClick(apiKey))}>
                        <button type="button" aria-label={strings.ButtonDelete} className="material-symbols text-base">
                          delete
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-base text-gray-300 py-4">{strings.LabelNoApiKeys}</p>
        )}
      </div>
    </div>
  )
}
