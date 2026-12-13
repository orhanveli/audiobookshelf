import { useMatches } from '@tanstack/react-router'
import type { ItemEditTabProps } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { nuxtRouteName } from '@/lib/route-name'
import { useSession } from '@/stores/session'
import { ChaptersTable } from '../../../tables/ChaptersTable'
import { Btn } from '../../../ui/Btn'

/** Legacy `modals/item/tabs/Chapters.vue`. */
export function Chapters({ libraryItem, onClose }: ItemEditTabProps) {
  const strings = useStrings()
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const current = useMatches({ select: (matches) => ({ name: nuxtRouteName(matches.at(-1)?.routeId ?? ''), id: (matches.at(-1)?.params as { id?: string } | undefined)?.id }) })
  const chapters = ('chapters' in libraryItem.media ? libraryItem.media.chapters : null) || []

  // The link does not navigate when its page is already open, so the modal closes instead.
  const clickAddChapters = () => {
    if (current.name === 'audiobook-id-chapters' && current.id === libraryItem.id) onClose()
  }

  return (
    <div className="w-full h-full overflow-y-auto overflow-x-hidden px-4 py-6">
      <div className="w-full mb-4">
        {chapters.length > 0 && <ChaptersTable libraryItem={libraryItem} keepOpen onClose={onClose} />}
        {!chapters.length && (
          <div className="py-4 text-center">
            <p className="mb-8 text-xl">{strings.MessageNoChapters}</p>
            {userCanUpdate && (
              <Btn to={`/audiobook/${libraryItem.id}/chapters`} onClick={clickAddChapters}>
                {strings.ButtonAddChapters}
              </Btn>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
