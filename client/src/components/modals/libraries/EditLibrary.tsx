import { useEffect, useRef, useState } from 'react'
import { useSearchProviders } from '@/api/search-providers'
import type { LibraryFolder, MediaType } from '@/api/types/library'
import { useStrings } from '@/lib/i18n'
import { Btn } from '../../ui/Btn'
import { Dropdown } from '../../ui/Dropdown'
import { EditableText } from '../../ui/EditableText'
import { MediaIconPicker } from '../../ui/MediaIconPicker'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import './EditLibrary.css'
import { LazyFolderChooser } from './LazyFolderChooser'
import type { LibraryCopy, LibraryTabHandle, LibraryTabProps } from './types'

type FolderDraft = Partial<LibraryFolder> & { fullPath: string }

/** Legacy `EditLibrary.vue`: the details tab (media type, name, icon, provider, folders). */
export function EditLibrary({ isNew, library, onUpdate, handleRef }: LibraryTabProps & { isNew: boolean }) {
  const strings = useStrings()
  const providersQuery = useSearchProviders()
  const [name, setName] = useState(library.name)
  const [provider, setProvider] = useState(library.provider)
  const [icon, setIcon] = useState(library.icon)
  const [folders, setFolders] = useState<FolderDraft[]>(library.folders.map((p) => ({ ...p })))
  const [mediaType, setMediaType] = useState<MediaType>(library.mediaType)
  const [newFolderPath, setNewFolderPath] = useState('')
  const [showDirectoryPicker, setShowDirectoryPicker] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const newFolderRef = useRef<HTMLInputElement>(null)
  const folderRefs = useRef<(HTMLInputElement | null)[]>([])

  const providers = (mediaType === 'podcast' ? providersQuery.data?.podcasts : providersQuery.data?.books) ?? []
  const folderPaths = folders.map((f) => f.fullPath)

  const emit = (patch: Partial<Pick<LibraryCopy, 'name' | 'provider' | 'folders' | 'icon' | 'mediaType'>> = {}) => onUpdate({ name, provider, folders: folders as LibraryFolder[], icon, mediaType, ...patch })

  // Legacy `checkBlurExpressionInput`: blur every input so pending text is committed before saving.
  useEffect(() => {
    if (!handleRef) return
    handleRef.current = {
      checkBlurExpressionInput: () => {
        nameRef.current?.blur()
        folderRefs.current.forEach((i) => i?.blur())
        newFolderRef.current?.blur()
        return false
      }
    } satisfies LibraryTabHandle
    return () => {
      handleRef.current = null
    }
  })

  const removeFolder = (folder: FolderDraft) => {
    const next = folders.filter((f) => f.fullPath !== folder.fullPath)
    setFolders(next)
    emit({ folders: next as LibraryFolder[] })
  }

  const newFolderInputBlurred = () => {
    if (!newFolderPath) return
    const next = [...folders, { fullPath: newFolderPath }]
    setFolders(next)
    setNewFolderPath('')
    emit({ folders: next as LibraryFolder[] })
  }

  const changedMediaType = (value: MediaType) => {
    setMediaType(value)
    const list = (value === 'podcast' ? providersQuery.data?.podcasts : providersQuery.data?.books) ?? []
    const nextProvider = list[0]?.value ?? provider
    setProvider(nextProvider)
    emit({ mediaType: value, provider: nextProvider })
  }

  const selectFolder = (fullPath: string) => {
    const next = [...folders, { fullPath }]
    setFolders(next)
    setShowDirectoryPicker(false)
    emit({ folders: next as LibraryFolder[] })
  }

  if (showDirectoryPicker) return <LazyFolderChooser paths={folderPaths} onBack={() => setShowDirectoryPicker(false)} onSelect={selectFolder} />

  return (
    <div className="w-full h-full md:px-4 py-2 mb-4">
      <div className="w-full h-full md:py-4">
        <div className="flex flex-wrap md:flex-nowrap -mx-1 mb-2">
          <div className="w-2/5 md:w-72 px-1 py-1 md:py-0">
            <Dropdown
              value={mediaType}
              items={[
                { value: 'book', text: strings.LabelBooks },
                { value: 'podcast', text: strings.LabelPodcasts }
              ]}
              label={strings.LabelMediaType}
              disabled={!isNew}
              small
              onChange={(v) => changedMediaType(v as MediaType)}
            />
          </div>
          <div className="w-full md:grow px-1 py-1 md:py-0">
            <TextInputWithLabel
              ref={nameRef}
              value={name}
              label={strings.LabelLibraryName}
              onChange={setName}
              onBlur={() => {
                if (name !== library.name) emit()
              }}
            />
          </div>
          <div className="w-1/5 md:w-18 px-1 py-1 md:py-0">
            <MediaIconPicker
              value={icon}
              label={strings.LabelIcon}
              onChange={(v) => {
                setIcon(v)
                emit({ icon: v })
              }}
            />
          </div>
          <div className="w-2/5 md:w-72 px-1 py-1 md:py-0">
            <Dropdown
              value={provider}
              items={providers}
              label={strings.LabelMetadataProvider}
              small
              onChange={(v) => {
                setProvider(String(v))
                emit({ provider: String(v) })
              }}
            />
          </div>
        </div>

        <div className="folders-container overflow-y-auto w-full py-2 mb-2">
          <p className="px-1 text-sm font-semibold">{strings.LabelFolders}</p>
          {folders.map((folder, index) => (
            <div key={index} className="w-full flex items-center py-1 px-2">
              <span className="material-symbols fill mr-2 text-yellow-200" style={{ fontSize: '1.2rem' }}>
                folder
              </span>
              <EditableText
                ref={(el) => {
                  folderRefs.current[index] = el
                }}
                value={folder.fullPath}
                readonly={!!folder.id}
                className="w-full"
                onChange={(v) => setFolders((fs) => fs.map((f, i) => (i === index ? { ...f, fullPath: v } : f)))}
                onBlur={() => {
                  if (!folder.fullPath) removeFolder(folder)
                }}
              />
              {folders.length > 1 && (
                <button type="button" aria-label={strings.ButtonRemove} className="material-symbols text-2xl ml-2 cursor-pointer hover:text-error" onClick={() => removeFolder(folder)}>
                  close
                </button>
              )}
            </div>
          ))}
          <div className="flex py-1 px-2 items-center w-full">
            <span className="material-symbols fill mr-2 text-yellow-200" style={{ fontSize: '1.2rem' }}>
              folder
            </span>
            <EditableText ref={newFolderRef} value={newFolderPath} placeholder={strings.PlaceholderNewFolderPath} className="w-full" onChange={setNewFolderPath} onBlur={newFolderInputBlurred} />
          </div>

          <Btn className="w-full mt-2" color="bg-primary" onClick={() => setShowDirectoryPicker(true)}>
            {strings.ButtonBrowseForFolder}
          </Btn>
        </div>
      </div>
    </div>
  )
}
