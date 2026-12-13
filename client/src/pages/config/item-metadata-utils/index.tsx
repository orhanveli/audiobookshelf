import { Link } from '@tanstack/react-router'
import { SettingsContent } from '@/components/app/SettingsContent'
import { useStrings } from '@/lib/i18n'

const links = [
  { to: '/config/item-metadata-utils/tags', label: 'HeaderManageTags', margin: 'mt-6 mb-2' },
  { to: '/config/item-metadata-utils/genres', label: 'HeaderManageGenres', margin: 'my-2' },
  { to: '/config/item-metadata-utils/custom-metadata-providers', label: 'HeaderCustomMetadataProviders', margin: 'my-2' }
] as const

/** Legacy `pages/config/item-metadata-utils/index.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  return (
    <div>
      <SettingsContent headerText={strings.HeaderItemMetadataUtils}>
        {links.map((l) => (
          <Link key={l.to} to={l.to} className={`block w-full rounded-sm bg-primary/40 hover:bg-primary/60 text-gray-300 hover:text-white p-4 ${l.margin}`}>
            <div className="flex justify-between">
              <p>{strings[l.label]}</p>
              <span className="material-symbols">arrow_forward</span>
            </div>
          </Link>
        ))}
      </SettingsContent>
    </div>
  )
}
