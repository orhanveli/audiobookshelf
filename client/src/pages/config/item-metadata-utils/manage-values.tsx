import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { loadValues, removeValue, renameValue, type MetadataValueKind } from '@/api/metadata-utils'
import { Btn } from '@/components/ui/Btn'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { TextInput } from '@/components/ui/TextInput'
import { cn } from '@/lib/cn'
import { getString, useStrings, type StringKey } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'

const keys = {
  genre: { header: 'HeaderManageGenres', empty: 'MessageNoGenres', rename: 'MessageConfirmRenameGenre', merge: 'MessageConfirmRenameGenreMergeNote', warning: 'MessageConfirmRenameGenreWarning' },
  tag: { header: 'HeaderManageTags', empty: 'MessageNoTags', rename: 'MessageConfirmRenameTag', merge: 'MessageConfirmRenameTagMergeNote', warning: 'MessageConfirmRenameTagWarning' }
} satisfies Record<MetadataValueKind, Record<string, StringKey>>

/** Legacy `pages/config/item-metadata-utils/{genres,tags}.vue` (the two files differ only in the value kind). */
export function ManageValues({ kind }: { kind: MetadataValueKind }) {
  const strings = useStrings()
  const showConfirm = useUiStore((s) => s.showConfirm)
  const k = keys[kind]
  const [loading, setLoading] = useState(false)
  const [values, setValues] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [newName, setNewName] = useState('')

  useEffect(() => {
    setLoading(true)
    loadValues(kind)
      .then((list) => setValues([...list].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))))
      .catch((error) => console.error(`Failed to load ${kind}s`, error))
      .finally(() => setLoading(false))
  }, [kind])

  const cancelEdit = () => {
    setNewName('')
    setEditing(null)
  }

  const rename = async (from: string, to: string) => {
    setLoading(true)
    try {
      const res = await renameValue(kind, from, to)
      toast.success(getString('MessageItemsUpdated', [res.numItemsUpdated]))
      setValues((list) => (res.merged ? list.filter((v) => v !== to) : list).map((v) => (v === from ? to : v)))
      cancelEdit()
    } catch (error) {
      console.error(`Failed to rename ${kind}`, error)
      toast.error(strings.ToastRenameFailed)
    } finally {
      setLoading(false)
    }
  }

  const save = () => {
    const name = newName.trim()
    setNewName(name)
    if (!name || editing === null) return
    if (editing === name) return cancelEdit()

    const exists = values.find((v) => v !== editing && v === name)
    const existsOfDifferentCase = !exists ? values.find((v) => v !== editing && v.toLowerCase() === name.toLowerCase()) : null
    let message = getString(k.rename, [editing, name])
    if (exists) message += ` ${strings[k.merge]}`
    else if (existsOfDifferentCase) message += ` ${getString(k.warning, [existsOfDifferentCase])}`
    const from = editing
    showConfirm({ message, type: 'yesNo', callback: (confirmed) => confirmed && rename(from, name) })
  }

  const remove = (value: string) => {
    showConfirm({
      message: `Are you sure you want to remove ${kind} "${value}" from all items?`,
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        setLoading(true)
        try {
          const res = await removeValue(kind, value)
          toast.success(getString('MessageItemsUpdated', [res.numItemsUpdated]))
          setValues((list) => list.filter((v) => v !== value))
        } catch (error) {
          console.error(`Failed to remove ${kind}`, error)
          toast.error(strings.ToastRemoveFailed)
        } finally {
          setLoading(false)
        }
      }
    })
  }

  return (
    <div className="bg-bg rounded-md shadow-lg border border-white/5 p-4 mb-8 relative" style={{ minHeight: 200 }}>
      <div className="flex items-center mb-4">
        <Link to="/config/item-metadata-utils" className="w-8 h-8 flex items-center justify-center rounded-full cursor-pointer hover:bg-white/10 text-center">
          <span className="material-symbols text-2xl">arrow_back</span>
        </Link>

        <h1 className="text-xl mx-2">{strings[k.header]}</h1>
      </div>

      {!values.length && !loading && <p className="text-center py-8 text-lg">{strings[k.empty]}</p>}

      <div className="border border-white/10">
        {values.map((value, index) => (
          <div key={value} className={cn('w-full p-2 flex items-center text-gray-400 hover:text-white', index % 2 === 0 && 'bg-primary/20')}>
            {editing !== value ? <p className="text-sm md:text-base text-gray-100">{value}</p> : <TextInput value={newName} onChange={setNewName} />}
            <div className="grow" />
            {editing !== value ? (
              <>
                <IconBtn icon="edit" borderless size={8} iconFontSize="1.1rem" className="mx-1" onClick={() => (setNewName(value), setEditing(value))} />
                <IconBtn icon="delete" borderless size={8} iconFontSize="1.1rem" onClick={() => remove(value)} />
              </>
            ) : (
              <>
                <Btn color="bg-success" small className="mx-2" onClick={(e) => (e.stopPropagation(), save())}>
                  {strings.ButtonSave}
                </Btn>
                <Btn small onClick={(e) => (e.stopPropagation(), cancelEdit())}>
                  {strings.ButtonCancel}
                </Btn>
              </>
            )}
          </div>
        ))}
      </div>

      {loading && (
        <div className="absolute top-0 left-0 w-full h-full bg-black/25 rounded-md">
          <div className="sticky top-0 left-0 w-full h-full flex items-center justify-center" style={{ maxHeight: '80vh' }}>
            <LoadingIndicator />
          </div>
        </div>
      )}
    </div>
  )
}
