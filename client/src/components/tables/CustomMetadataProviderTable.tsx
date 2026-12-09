import { removeCustomProvider } from '@/api/metadata-utils'
import type { CustomMetadataProvider } from '@/api/types/config-b'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { LoadingIndicator } from '../ui/LoadingIndicator'
import './CustomMetadataProviderTable.css'

/** Legacy `tables/CustomMetadataProviderTable.vue`. The header value is shown masked until hovered, as legacy. */
export function CustomMetadataProviderTable({ providers, processing, onProcessing, onRemoved, className }: { providers: CustomMetadataProvider[]; processing: boolean; onProcessing: (processing: boolean) => void; onRemoved: (id: string) => void; className?: string }) {
  const strings = useStrings()
  const showConfirm = useUiStore((s) => s.showConfirm)

  const removeProvider = (provider: CustomMetadataProvider) => {
    showConfirm({
      message: getString('MessageConfirmDeleteMetadataProvider', [provider.name]),
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        onProcessing(true)
        try {
          await removeCustomProvider(provider.id)
          toast.success(strings.ToastProviderRemoveSuccess)
          onRemoved(provider.id)
        } catch (error) {
          console.error('Failed to remove provider', error)
          toast.error(strings.ToastRemoveFailed)
        } finally {
          onProcessing(false)
        }
      }
    })
  }

  return (
    <div className={`min-h-40 ${className ?? ''}`}>
      {providers.length ? (
        <table id="providers">
          <tbody>
            <tr>
              <th>{strings.LabelName}</th>
              <th>URL</th>
              <th>Authorization Header Value</th>
              <th className="w-12"></th>
            </tr>
            {providers.map((provider) => (
              <tr key={provider.id}>
                <td className="text-sm">{provider.name}</td>
                <td className="text-sm">{provider.url}</td>
                <td className="text-sm">{provider.authHeaderValue && <span className="custom-provider-api-key">{provider.authHeaderValue}</span>}</td>
                <td className="py-0">
                  <div className="h-8 w-8 flex items-center justify-center text-white/50 hover:text-error cursor-pointer" onClick={(e) => (e.stopPropagation(), removeProvider(provider))}>
                    <button type="button" aria-label={strings.ButtonDelete} className="material-symbols text-base">
                      delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !processing && (
          <div className="text-center py-8">
            <p className="text-lg">{strings.LabelNoCustomMetadataProviders}</p>
          </div>
        )
      )}

      {processing && (
        <div className="absolute inset-0 h-full flex items-center justify-center bg-black/40 rounded-md">
          <LoadingIndicator />
        </div>
      )}
    </div>
  )
}
