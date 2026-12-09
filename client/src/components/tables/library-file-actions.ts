import { useState } from 'react'
import { downloadFile } from '@/lib/download'
import { api, apiUrl } from '@/lib/http'
import { getString } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { session, useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

// Shared by the item tables: legacy `TracksTable`, `LibraryFilesTable`, `EbookFilesTable` and their rows.

/** Legacy `showFullPath`: admins only, remembered in localStorage `showFullPath` (`1`/`0`). */
export function useShowFullPath(): [boolean, () => void] {
  const userIsAdmin = useSession((s) => isAdminOrUp(s.user))
  const [showFullPath, setShowFullPath] = useState(() => userIsAdmin && !!Number(localStorage.getItem('showFullPath') || 0))
  const toggle = () => {
    localStorage.setItem('showFullPath', showFullPath ? '0' : '1')
    setShowFullPath(!showFullPath)
  }
  return [showFullPath, toggle]
}

/** Legacy compatibility: a plain link download cannot send a header, so the token goes in the query (PORTING.md Task 5 ledger). */
export function downloadLibraryFile(libraryItemId: string, ino: string, filename: string): void {
  downloadFile(apiUrl(`/api/items/${libraryItemId}/file/${ino}/download?token=${session.getState().accessToken}`), filename)
}

/** Confirms, then `DELETE /api/items/:id/file/:ino`; `setProcessing` brackets the request (ebook rows). */
export function confirmDeleteLibraryFile(libraryItemId: string, ino: string, setProcessing?: (v: boolean) => void): void {
  useUiStore.getState().showConfirm({
    message: getString('MessageConfirmDeleteFile'),
    callback: (confirmed) => {
      if (!confirmed) return
      setProcessing?.(true)
      api
        .delete(`/api/items/${libraryItemId}/file/${ino}`)
        .then(() => toast.success(getString('ToastDeleteFileSuccess')))
        .catch((error: unknown) => {
          console.error('Failed to delete file', error)
          toast.error(getString('ToastDeleteFileFailed'))
        })
        .finally(() => setProcessing?.(false))
    },
    type: 'yesNo'
  })
}
