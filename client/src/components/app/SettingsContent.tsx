import type { ReactNode } from 'react'
import './SettingsContent.css'

/**
 * Legacy `app/SettingsContent.vue`: the card around each settings section. `description` is HTML from the i18n strings
 * (legacy `v-html`); never pass user or server data.
 */
export function SettingsContent({ headerText, description, headerPrefix, headerItems, children }: { headerText?: string; description?: string; headerPrefix?: ReactNode; headerItems?: ReactNode; children?: ReactNode }) {
  return (
    <div className="bg-bg rounded-md shadow-lg border border-white/5 p-2 sm:p-4 mb-8">
      <div className="flex items-center mb-2">
        {headerPrefix}
        <h1 className="text-xl">{headerText}</h1>

        {headerItems}
      </div>

      {description && <p id="settings-description" className="mb-6 text-gray-200" dangerouslySetInnerHTML={{ __html: description }} />}

      {children}
    </div>
  )
}
