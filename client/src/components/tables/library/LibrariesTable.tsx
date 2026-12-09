import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { ensureLibrary, useLibraries, useCurrentLibrary } from '@/api/libraries'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { Library } from '@/api/types/library'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { Btn } from '../../ui/Btn'
import { LibraryItem } from './LibraryItem'
import { SortableRows } from './SortableRows'

/** Legacy `libraries/getSortedLibraries`. */
const sortLibraries = (libraries: Library[]) => libraries.map((lib) => ({ ...lib })).sort((a, b) => a.displayOrder - b.displayOrder)

/** Legacy `LibrariesTable.vue`: the sortable list of libraries. */
export function LibrariesTable({ onShowLibraryModal }: { onShowLibraryModal: (library: Library | null) => void }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const currentLibraryId = useCurrentLibrary()?.id ?? null
  const libraries = sortLibraries(useLibraries().data ?? [])
  const [copies, setCopies] = useState<Library[]>(libraries)
  const [drag, setDrag] = useState(false)
  const orderTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  const librariesRef = useRef(libraries)
  librariesRef.current = libraries
  const copiesRef = useRef(copies)
  copiesRef.current = copies

  // Legacy re-copied whenever the store list changed (`librariesUpdated` listener).
  const signature = JSON.stringify(libraries)
  useEffect(() => setCopies(libraries), [signature]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(orderTimeout.current), [])

  const saveOrder = async () => {
    const currOrder = librariesRef.current.map((lib) => lib.id).join(',')
    const libraryOrderData = copiesRef.current.map((library, i) => ({ newOrder: i + 1, oldOrder: library.displayOrder, id: library.id }))
    if (currOrder === libraryOrderData.map((lib) => lib.id).join(',')) return
    const response = await api.post<{ libraries?: Library[] }>('/api/libraries/order', libraryOrderData)
    if (response?.libraries?.length) queryClient.setQueryData(qk.libraries(), response.libraries)
  }

  const checkOrder = () => {
    clearTimeout(orderTimeout.current)
    orderTimeout.current = setTimeout(() => void saveOrder(), 500)
  }

  const setLibrary = async (library: Library) => {
    await ensureLibrary(library.id)
    await navigate({ to: `/library/${library.id}` })
  }

  return (
    <div className="pt-2">
      {copies.length > 0 && (
        <SortableRows
          items={copies}
          onDragStart={() => {
            setDrag(true)
            clearTimeout(orderTimeout.current)
          }}
          onDragEnd={() => {
            setDrag(false)
            checkOrder()
          }}
          onReorder={(next) => {
            copiesRef.current = next
            setCopies(next)
          }}
          renderItem={(library, { handle }) => <LibraryItem library={library} selected={currentLibraryId === library.id} dragging={drag} handle={handle} onEdit={onShowLibraryModal} onClick={(l) => void setLibrary(l)} />}
        />
      )}
      {!libraries.length && (
        <div className="pb-4">
          <Btn onClick={() => onShowLibraryModal(null)}>{strings.ButtonAddYourFirstLibrary}</Btn>
        </div>
      )}

      {libraries.length > 0 && libraries.some((li) => li.mediaType === 'book') && (
        <p className="text-xs mt-4 text-gray-200">
          **<strong>{strings.ButtonMatchBooks}</strong> {strings.MessageMatchBooksDescription}
        </p>
      )}
    </div>
  )
}
