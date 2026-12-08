import { useEffect, useState, type FormEvent } from 'react'
import { useLibraries } from '@/api/libraries'
import type { UserPermissions, UserType, User } from '@/api/types/user'
import { api, ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { Dropdown } from '../ui/Dropdown'
import { MultiSelectDropdown } from '../ui/MultiSelectDropdown'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { Modal } from './Modal'

/** The account form's state (legacy `newUser`); `permissions` is always set. */
interface NewUser {
  username: string | null
  email: string | null
  password: string | null | undefined
  type: UserType
  isActive: boolean
  permissions: UserPermissions
  librariesAccessible: string[]
  itemTagsSelected: string[]
}

const emptyUser = (): NewUser => ({ username: null, email: null, password: null, type: 'user', isActive: true, permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: false, selectedTagsNotAccessible: false, createEreader: false }, librariesAccessible: [], itemTagsSelected: [] })

const fromAccount = (account: User): NewUser => ({ username: account.username, email: account.email, password: (account as { password?: string }).password, type: account.type, isActive: account.isActive, permissions: { ...account.permissions }, librariesAccessible: [...(account.librariesAccessible || [])], itemTagsSelected: [...(account.itemTagsSelected || [])] })

/** Legacy `userTypeUpdated`: the permission set of the chosen type. */
const permissionsForType = (type: UserType): UserPermissions => ({ download: type !== 'guest', update: type === 'admin', delete: type === 'admin', upload: type === 'admin', accessExplicitContent: type === 'admin', accessAllLibraries: true, accessAllTags: true, selectedTagsNotAccessible: false, createEreader: type === 'admin' })

const errorText = (error: unknown): string => (error instanceof ApiError && typeof error.data === 'string' ? error.data : '')

function PermissionRow({ id, label, value, onChange }: { id?: string; label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center my-2 max-w-md">
      <div className="w-1/2">
        <p id={id}>{label}</p>
      </div>
      <div className="w-1/2">
        <ToggleSwitch labeledBy={id} value={value} onChange={onChange} />
      </div>
    </div>
  )
}

/** Legacy `modals/AccountModal.vue`: create or edit a user account and its permissions. */
export function AccountModal({ open, onOpenChange, account }: { open: boolean; onOpenChange: (open: boolean) => void; account?: User | null }) {
  const strings = useStrings()
  const libraries = useLibraries().data ?? []
  const [processing, setProcessing] = useState(false)
  const [newUser, setNewUser] = useState<NewUser>(emptyUser)
  const [tags, setTags] = useState<string[]>([])
  const [unlinkingFromOpenID, setUnlinkingFromOpenID] = useState(false)
  const isNew = !account
  const isEditingRoot = account?.type === 'root'
  const hasOpenIDLink = !!account?.hasOpenIDLink

  useEffect(() => {
    if (!open) return
    setNewUser(account ? fromAccount(account) : emptyUser())
    api
      .get<{ tags: string[] }>('/api/tags')
      .then((res) => setTags(res.tags))
      .catch((error) => console.error('Failed to load tags', error))
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const patch = (p: Partial<NewUser>) => setNewUser((u) => ({ ...u, ...p }))
  const patchPermissions = (p: Partial<UserPermissions>) => setNewUser((u) => ({ ...u, permissions: { ...u.permissions, ...p } }))

  const accessAllLibrariesToggled = (val: boolean) => {
    setNewUser((u) => {
      let librariesAccessible = u.librariesAccessible
      if (!val && !librariesAccessible.length) librariesAccessible = libraries.map((l) => l.id)
      else if (val && librariesAccessible.length) librariesAccessible = []
      return { ...u, permissions: { ...u.permissions, accessAllLibraries: val }, librariesAccessible }
    })
  }

  const accessAllTagsToggled = (val: boolean) => {
    setNewUser((u) => ({ ...u, permissions: { ...u.permissions, accessAllTags: val, ...(val ? { selectedTagsNotAccessible: false } : {}) }, itemTagsSelected: val && u.itemTagsSelected.length ? [] : u.itemTagsSelected }))
  }

  const unlinkOpenID = () =>
    useUiStore.getState().showConfirm({
      message: strings.MessageConfirmUnlinkOpenId,
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed || !account) return
        setUnlinkingFromOpenID(true)
        try {
          await api.patch(`/api/users/${account.id}/openid-unlink`)
          toast.success(strings.ToastUnlinkOpenIdSuccess)
          onOpenChange(false)
        } catch (error) {
          console.error('Failed to unlink user from OpenID', error)
          toast.error(strings.ToastUnlinkOpenIdFailed)
        }
        setUnlinkingFromOpenID(false)
      }
    })

  const submitUpdateAccount = async (acct: User, form: NewUser) => {
    const payload: Partial<NewUser> = { ...form }
    if (!payload.password || payload.type === 'root') delete payload.password
    if (payload.type === 'root' && !payload.isActive) return
    setProcessing(true)
    try {
      const data = await api.patch<{ error?: string; user: User }>(`/api/users/${acct.id}`, payload)
      setProcessing(false)
      if (data.error) return void toast.error(`${strings.ToastFailedToUpdate}: ${data.error}`)
      const me = useSession.getState().user
      if (me && data.user.id === me.id && data.user.accessToken !== me.accessToken) useSession.getState().setAccessToken(data.user.accessToken ?? null)
      toast.success(strings.ToastAccountUpdateSuccess)
      onOpenChange(false)
    } catch (error) {
      setProcessing(false)
      console.error('Failed to update account', error)
      toast.error(errorText(error) || strings.ToastFailedToUpdate)
    }
  }

  const submitCreateAccount = async (form: NewUser) => {
    if (!form.password) return void toast.error(strings.ToastNewUserPasswordError)
    setProcessing(true)
    try {
      const data = await api.post<{ error?: string }>('/api/users', { ...form })
      setProcessing(false)
      if (data.error) return void toast.error(strings.ToastNewUserCreatedFailed + ': ' + data.error)
      toast.success(strings.ToastNewUserCreatedSuccess)
      onOpenChange(false)
    } catch (error) {
      setProcessing(false)
      console.error('Failed to create account', error)
      toast.error(errorText(error) || 'Failed to create account')
    }
  }

  const submitForm = (e: FormEvent) => {
    e.preventDefault()
    // Legacy `v-model.trim` kept the model trimmed while the input still showed what was typed.
    const form: NewUser = { ...newUser, username: newUser.username?.trim() || null, email: newUser.email == null ? null : newUser.email.trim() }
    if (!form.username) return void toast.error(strings.ToastNewUserUsernameError)
    if (!form.permissions.accessAllLibraries && !form.librariesAccessible.length) return void toast.error(strings.ToastNewUserLibraryError)
    if (!form.permissions.accessAllTags && !form.itemTagsSelected.length) return void toast.error(strings.ToastNewUserTagError)
    if (account) void submitUpdateAccount(account, form)
    else void submitCreateAccount(form)
  }

  const title = isNew ? strings.HeaderNewAccount : strings.HeaderUpdateAccount
  const p = newUser.permissions

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="account"
      title={title}
      width={800}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <form onSubmit={submitForm}>
        <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 overflow-y-auto overflow-x-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
          <div className="w-full p-8">
            <div className="flex py-2">
              <div className="w-1/2 px-2">
                <TextInputWithLabel value={newUser.username} label={strings.LabelUsername} trimWhitespace onChange={(v) => patch({ username: v })} />
              </div>
              <div className="w-1/2 px-2">{!isEditingRoot ? <TextInputWithLabel value={newUser.password} label={isNew ? strings.LabelPassword : strings.LabelChangePassword} type="password" onChange={(v) => patch({ password: v })} /> : <TextInputWithLabel value={newUser.email} label={strings.LabelEmail} trimWhitespace onChange={(v) => patch({ email: v })} />}</div>
            </div>
            {!isEditingRoot && (
              <div className="flex py-2">
                <div className="w-1/2 px-2">
                  <TextInputWithLabel value={newUser.email} label={strings.LabelEmail} trimWhitespace onChange={(v) => patch({ email: v })} />
                </div>
                <div className="px-2 w-52">
                  <Dropdown
                    value={newUser.type}
                    label={strings.LabelAccountType}
                    items={[
                      { text: strings.LabelAccountTypeGuest, value: 'guest' },
                      { text: strings.LabelAccountTypeUser, value: 'user' },
                      { text: strings.LabelAccountTypeAdmin, value: 'admin' }
                    ]}
                    small
                    onChange={(type) => patch({ type: type as UserType, permissions: permissionsForType(type as UserType) })}
                  />
                </div>

                <div className="flex items-center pt-4 px-2">
                  <p className="px-3 font-semibold" id="user-enabled-toggle">
                    {strings.LabelEnable}
                  </p>
                  <ToggleSwitch labeledBy="user-enabled-toggle" value={newUser.isActive} onChange={(v) => patch({ isActive: v })} />
                </div>
              </div>
            )}

            {!isEditingRoot && (
              <div className="w-full border-t border-b border-black-200 py-2 px-3 mt-4">
                <p className="text-lg mb-2 font-semibold">{strings.HeaderPermissions}</p>
                <PermissionRow id="download-permissions-toggle" label={strings.LabelPermissionsDownload} value={p.download} onChange={(v) => patchPermissions({ download: v })} />
                <PermissionRow id="update-permissions-toggle" label={strings.LabelPermissionsUpdate} value={p.update} onChange={(v) => patchPermissions({ update: v })} />
                <PermissionRow id="delete-permissions-toggle" label={strings.LabelPermissionsDelete} value={p.delete} onChange={(v) => patchPermissions({ delete: v })} />
                <PermissionRow id="upload-permissions-toggle" label={strings.LabelPermissionsUpload} value={p.upload} onChange={(v) => patchPermissions({ upload: v })} />
                <PermissionRow id="ereader-permissions-toggle" label={strings.LabelPermissionsCreateEreader} value={!!p.createEreader} onChange={(v) => patchPermissions({ createEreader: v })} />
                <PermissionRow id="explicit-content-permissions-toggle" label={strings.LabelPermissionsAccessExplicitContent} value={p.accessExplicitContent} onChange={(v) => patchPermissions({ accessExplicitContent: v })} />
                <PermissionRow id="access-all-libs--permissions-toggle" label={strings.LabelPermissionsAccessAllLibraries} value={p.accessAllLibraries} onChange={accessAllLibrariesToggled} />

                {!p.accessAllLibraries && (
                  <div className="my-4">
                    <MultiSelectDropdown value={newUser.librariesAccessible} items={libraries.map((lib) => ({ text: lib.name, value: lib.id }))} label={strings.LabelLibrariesAccessibleToUser} onChange={(v) => patch({ librariesAccessible: v })} />
                  </div>
                )}

                <PermissionRow label={strings.LabelPermissionsAccessAllTags} value={p.accessAllTags} onChange={accessAllTagsToggled} />
                {!p.accessAllTags && (
                  <div className="my-4">
                    <div className="flex items-center">
                      <MultiSelectDropdown value={newUser.itemTagsSelected} items={tags.map((t) => ({ text: t, value: t }))} label={p.selectedTagsNotAccessible ? strings.LabelTagsNotAccessibleToUser : strings.LabelTagsAccessibleToUser} onChange={(v) => patch({ itemTagsSelected: v })} />
                      <div className="flex items-center pt-4 px-2">
                        <p className="px-3 font-semibold" id="selected-tags-not-accessible--permissions-toggle">
                          {strings.LabelInvert}
                        </p>
                        <ToggleSwitch labeledBy="selected-tags-not-accessible--permissions-toggle" value={!!p.selectedTagsNotAccessible} onChange={(v) => patchPermissions({ selectedTagsNotAccessible: v })} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex pt-4 px-2">
              {hasOpenIDLink && (
                <Btn small loading={unlinkingFromOpenID} color="bg-primary" type="button" className="mr-2" onClick={unlinkOpenID}>
                  {strings.ButtonUnlinkOpenId}
                </Btn>
              )}
              {isEditingRoot && (
                <Btn small className="flex items-center" to="/account">
                  {strings.ButtonChangeRootPassword}
                </Btn>
              )}
              <div className="grow" />
              <Btn color="bg-success" type="submit">
                {strings.ButtonSubmit}
              </Btn>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  )
}
