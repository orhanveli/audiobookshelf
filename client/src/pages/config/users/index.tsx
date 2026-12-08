import { useEffect, useState } from 'react'
import type { UserWithSession } from '@/api/types/config'
import { SettingsContent } from '@/components/app/SettingsContent'
import { AccountModal } from '@/components/modals/AccountModal'
import { UsersTable } from '@/components/tables/UsersTable'
import { Btn } from '@/components/ui/Btn'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStrings } from '@/lib/i18n'

/** Legacy `pages/config/users/index.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const [selectedAccount, setSelectedAccount] = useState<UserWithSession | null>(null)
  const [showAccountModal, setShowAccountModal] = useState(false)
  const [numUsers, setNumUsers] = useState(0)
  const show = (account: UserWithSession | null) => {
    setSelectedAccount(account)
    setShowAccountModal(true)
  }
  // Legacy `beforeDestroy` closed the account modal; unmounting the page does the same.
  useEffect(() => () => setShowAccountModal(false), [])

  return (
    <div>
      <SettingsContent
        headerText={strings.HeaderUsers}
        headerItems={
          <>
            {numUsers > 0 && (
              <div className="mx-2 px-1.5 rounded-lg bg-primary/50 text-gray-300/90 text-sm inline-flex items-center justify-center">
                <span>{numUsers}</span>
              </div>
            )}

            <Tooltip text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
              <a href="https://audiobookshelf.org/docs/documentation/server-management/user-management" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
                <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
              </a>
            </Tooltip>

            <div className="grow" />

            <Btn color="bg-primary" small onClick={() => show(null)}>
              {strings.ButtonAddUser}
            </Btn>
          </>
        }
      >
        <UsersTable onEdit={show} onNumUsers={setNumUsers} />
      </SettingsContent>
      <AccountModal open={showAccountModal} onOpenChange={setShowAccountModal} account={selectedAccount} />
    </div>
  )
}
