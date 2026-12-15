import { useState } from 'react'
import type { Library } from '@/api/types/library'
import { SettingsContent } from '@/components/app/SettingsContent'
import { EditModal } from '@/components/modals/libraries/EditModal'
import { LibrariesTable } from '@/components/tables/library/LibrariesTable'
import { Btn } from '@/components/ui/Btn'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStrings } from '@/lib/i18n'

/** Legacy `pages/config/libraries.vue`. Non-admins are redirected by the parent route. */
export function Page() {
  const strings = useStrings()
  const [showLibraryModal, setShowLibraryModal] = useState(false)
  const [selectedLibrary, setSelectedLibrary] = useState<Library | null>(null)
  const show = (library: Library | null) => {
    setSelectedLibrary(library)
    setShowLibraryModal(true)
  }

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderLibraries}
        headerItems={
          <>
            <Tooltip html text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
              <a href="https://audiobookshelf.org/docs/documentation/libraries/common-content/overview" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
                <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
              </a>
            </Tooltip>

            <div className="grow" />

            <Btn color="bg-primary" small onClick={() => show(null)}>
              {strings.ButtonAddLibrary}
            </Btn>
          </>
        }
      >
        <LibrariesTable onShowLibraryModal={show} />
      </SettingsContent>
      <EditModal open={showLibraryModal} onOpenChange={setShowLibraryModal} library={selectedLibrary} />
    </div>
  )
}
