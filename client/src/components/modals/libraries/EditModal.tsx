import { useEffect, useRef, useState } from 'react'
import { ensureLibrary } from '@/api/libraries'
import type { Library } from '@/api/types/library'
import { Constants } from '@/lib/constants'
import { api, ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { Btn } from '../../ui/Btn'
import { Modal } from '../Modal'
import { EditLibrary } from './EditLibrary'
import { LibraryScannerSettings } from './LibraryScannerSettings'
import { LibrarySettings } from './LibrarySettings'
import { LibraryTools } from './LibraryTools'
import { ScheduleScan } from './ScheduleScan'
import type { LibraryCopy, LibraryTabHandle, LibraryUpdate } from './types'
import './EditModal.css'

type TabId = 'details' | 'settings' | 'scanner' | 'schedule' | 'tools'

function newLibraryData(): LibraryCopy {
  return {
    name: '',
    provider: 'google',
    folders: [],
    icon: 'database',
    mediaType: 'book',
    settings: {
      coverAspectRatio: Constants.BookCoverAspectRatio.SQUARE,
      disableWatcher: false,
      skipMatchingMediaWithAsin: false,
      skipMatchingMediaWithIsbn: false,
      autoScanCronExpression: null,
      hideSingleBookSeries: false,
      onlyShowLaterBooksInContinueSeries: false,
      metadataPrecedence: ['folderStructure', 'audioMetatags', 'nfoFile', 'txtFiles', 'opfFile', 'absMetadata'],
      markAsFinishedPercentComplete: null,
      markAsFinishedTimeRemaining: 10
    } as LibraryCopy['settings']
  }
}

/** Legacy `mapLibraryToCopy`: only keys the copy has, `settings` merged key by key, `folders` copied without blank paths. */
function mapLibraryToCopy(copy: LibraryCopy, library: LibraryUpdate | Library): LibraryCopy {
  const next: LibraryCopy = { ...copy, settings: { ...copy.settings } }
  const source = library as Record<string, unknown>
  for (const key of Object.keys(copy)) {
    if (source[key] === undefined) continue
    if (key === 'folders') next.folders = (library.folders ?? []).map((f) => ({ ...f })).filter((f) => !!f.fullPath?.trim())
    else if (key === 'settings') Object.assign(next.settings, library.settings)
    else (next as unknown as Record<string, unknown>)[key] = source[key]
  }
  return next
}

/** What the update request carries: changed folders (by path), changed `settings` keys, other changed keys but never `mediaType`. */
function libraryUpdatePayload(copy: LibraryCopy, library: Library): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const key of Object.keys(copy) as (keyof LibraryCopy)[]) {
    if (key === 'folders') {
      if (copy.folders.map((f) => f.fullPath).join(',') !== library.folders.map((f) => f.fullPath).join(',')) payload.folders = [...copy.folders]
    } else if (key === 'settings') {
      for (const settingsKey of Object.keys(copy.settings) as (keyof LibraryCopy['settings'])[]) {
        if (copy.settings[settingsKey] !== library.settings[settingsKey]) {
          const settings = (payload.settings ??= {}) as Record<string, unknown>
          settings[settingsKey] = copy.settings[settingsKey]
        }
      }
    } else if (key !== 'mediaType' && copy[key] !== library[key]) {
      payload[key] = copy[key]
    }
  }
  return payload
}

const errorText = (error: unknown): string | null => (error instanceof ApiError && typeof error.data === 'string' && error.data ? error.data : null)

/** Legacy `modals/libraries/EditModal.vue`: create or edit a library over five tabs. */
export function EditModal({ open, onOpenChange, library }: { open: boolean; onOpenChange: (open: boolean) => void; library?: Library | null }) {
  const strings = useStrings()
  const [processing, setProcessing] = useState(false)
  const [selectedTab, setSelectedTab] = useState<TabId>('details')
  const [libraryCopy, setLibraryCopy] = useState<LibraryCopy | null>(null)
  const tabHandle = useRef<LibraryTabHandle | null>(null)
  // A tab's blur on submit emits an update synchronously (legacy mutated `libraryCopy` in place), so the submit reads the ref.
  const copyRef = useRef<LibraryCopy | null>(null)
  const applyCopy = (next: LibraryCopy | null) => {
    copyRef.current = next
    setLibraryCopy(next)
  }

  useEffect(() => {
    if (!open) return
    setSelectedTab('details')
    applyCopy(library ? mapLibraryToCopy(newLibraryData(), library) : newLibraryData())
    // Legacy re-initialised each time the modal was shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const title = library ? strings.HeaderUpdateLibrary : strings.HeaderNewLibrary
  const buttonText = library ? strings.ButtonSave : strings.ButtonCreate
  const mediaType = libraryCopy?.mediaType
  const tabs = (
    [
      { id: 'details', title: strings.HeaderDetails },
      { id: 'settings', title: strings.HeaderSettings },
      { id: 'scanner', title: strings.HeaderSettingsScanner },
      { id: 'schedule', title: strings.HeaderSchedule },
      { id: 'tools', title: strings.HeaderTools }
    ] satisfies { id: TabId; title: string }[]
  ).filter((tab) => {
    // Do not show tools tab for new libraries
    if (tab.id === 'tools' && !library) return false
    return tab.id !== 'scanner' || mediaType === 'book'
  })

  const validate = (copy: LibraryCopy | null) => {
    if (!copy?.name) return void toast.error(strings.ToastNameRequired)
    if (!copy.folders.length) return void toast.error(strings.ToastMustHaveAtLeastOnePath)
    return true
  }

  const submitUpdateLibrary = async (copy: LibraryCopy, current: Library) => {
    const payload = libraryUpdatePayload(copy, current)
    if (!Object.keys(payload).length) return void toast.info(strings.ToastNoUpdatesNecessary)
    setProcessing(true)
    try {
      const res = await api.patch<{ name: string }>(`/api/libraries/${current.id}`, payload)
      setProcessing(false)
      onOpenChange(false)
      toast.success(getString('ToastLibraryUpdateSuccess', [res.name]))
    } catch (error) {
      console.error(error)
      toast.error(errorText(error) ?? strings.ToastFailedToUpdate)
      setProcessing(false)
    }
  }

  const submitCreateLibrary = async (copy: LibraryCopy) => {
    setProcessing(true)
    try {
      const res = await api.post<{ id: string; name: string }>('/api/libraries', copy)
      setProcessing(false)
      onOpenChange(false)
      toast.success(getString('ToastLibraryCreateSuccess', [res.name]))
      // First library added
      if (!useLibraryStore.getState().currentLibraryId) void ensureLibrary(res.id)
    } catch (error) {
      console.error(error)
      toast.error(errorText(error) ?? strings.ToastLibraryCreateFailed)
      setProcessing(false)
    }
  }

  const submit = () => {
    // If custom expression input is focused then unfocus it instead of submitting
    if (tabHandle.current?.checkBlurExpressionInput()) return
    const copy = copyRef.current
    if (!validate(copy) || !copy) return
    if (library) void submitUpdateLibrary(copy, library)
    else void submitCreateLibrary(copy)
  }

  const tabProps = libraryCopy && { library: libraryCopy, onUpdate: (update: LibraryUpdate) => copyRef.current && applyCopy(mapLibraryToCopy(copyRef.current, update)), handleRef: tabHandle }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="edit-library"
      title={title}
      width={800}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-xl md:text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="absolute -top-10 left-0 z-10 w-full flex" role="tablist">
        {tabs.map((tab) => (
          <div key={tab.id} role="tab" aria-selected={selectedTab === tab.id} className={`w-28 rounded-t-lg flex items-center justify-center mr-1 cursor-pointer hover:bg-bg border-t border-l border-r border-black-300 tab text-xs sm:text-base ${selectedTab === tab.id ? 'tab-selected bg-bg pb-px' : 'bg-primary text-gray-400'}`} onClick={() => setSelectedTab(tab.id)}>
            {tab.title}
          </div>
        ))}
      </div>

      <div className="px-2 md:px-4 w-full text-sm pt-2 md:pt-6 pb-20 rounded-b-lg rounded-tr-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style={{ minHeight: '400px', maxHeight: '80vh' }}>
        {tabProps && open && (
          <>
            {selectedTab === 'details' && <EditLibrary key="details" isNew={!library} {...tabProps} />}
            {selectedTab === 'settings' && <LibrarySettings key="settings" {...tabProps} />}
            {selectedTab === 'scanner' && <LibraryScannerSettings key="scanner" {...tabProps} />}
            {selectedTab === 'schedule' && <ScheduleScan key="schedule" {...tabProps} />}
            {selectedTab === 'tools' && library && libraryCopy && <LibraryTools key="tools" library={libraryCopy} libraryId={library.id} onProcessingChange={setProcessing} />}
          </>
        )}

        {selectedTab !== 'tools' && (
          <div className="absolute bottom-0 left-0 w-full px-4 py-4 border-t border-white/10">
            <div className="flex justify-end">
              <Btn onClick={submit}>{buttonText}</Btn>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
