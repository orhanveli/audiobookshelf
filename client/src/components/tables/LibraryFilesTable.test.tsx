import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import type { ItemPageLibraryItem } from '@/api/types/item-page'
import { routerBasePath } from '@/config'
import * as download from '@/lib/download'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { LibraryFilesTable } from './LibraryFilesTable'

const meta = (filename: string) => ({ filename, ext: '', path: `/books/b/${filename}`, relPath: filename, size: 2048, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 })
const audioFile = { index: 1, ino: 'i1', metadata: meta('a.mp3'), addedAt: 0, updatedAt: 0, duration: 61, bitRate: 64000, format: 'MP3', codec: 'mp3', channels: 2, channelLayout: 'stereo', mimeType: 'audio/mpeg', timeBase: '1/14112000', metaTags: { tagAlbum: 'My Album' } }
const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  libraryFiles: [
    { ino: 'i1', metadata: meta('a.mp3'), addedAt: 0, updatedAt: 0, fileType: 'audio' },
    { ino: 'i2', metadata: meta('cover.jpg'), addedAt: 0, updatedAt: 0, fileType: 'image' }
  ],
  media: { audioFiles: [audioFile], metadata: {} }
} as unknown as ItemPageLibraryItem

async function openMenu(user: ReturnType<typeof renderWithProviders>['user'], filename: string) {
  const row = (await screen.findByText(filename)).closest('tr') as HTMLElement
  await user.click(row.querySelector('button[aria-label="More"]') as HTMLElement)
}

test('expanded shows the files; download uses the token URL; delete asks, then deletes the file', async () => {
  signIn(makeUser('root'))
  const dl = vi.spyOn(download, 'downloadFile').mockImplementation(() => {})
  const deleted = vi.fn()
  server.use(
    http.delete(routerBasePath + '/api/items/li1/file/i2', () => {
      deleted()
      return HttpResponse.json({})
    })
  )
  const { user } = renderWithProviders(<LibraryFilesTable libraryItem={item} expanded />)

  await openMenu(user, 'cover.jpg')
  // No "More Info" for a non-audio file
  expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['Download', 'Delete'])
  await user.click(screen.getByRole('menuitem', { name: 'Download' }))
  expect(dl).toHaveBeenCalledWith(`${routerBasePath}/api/items/li1/file/i2/download?token=token1`, 'cover.jpg')

  await openMenu(user, 'cover.jpg')
  await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  act(() => useUiStore.getState().confirm?.callback(true))
  await waitFor(() => expect(deleted).toHaveBeenCalled())
})

test('an admin opens the audio file data modal from "More Info" and probes the file', async () => {
  signIn(makeUser('root'))
  server.use(http.get(routerBasePath + '/api/items/li1/ffprobe/i1', () => HttpResponse.json({ format: { duration: 61 } })))
  const { user } = renderWithProviders(<LibraryFilesTable libraryItem={item} expanded />)

  await openMenu(user, 'a.mp3')
  await user.click(await screen.findByRole('menuitem', { name: 'More Info' }))
  expect(await screen.findByText('My Album')).toBeInTheDocument()
  expect(screen.getByDisplayValue('/books/b/a.mp3')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Probe Audio File' }))
  expect(await screen.findByDisplayValue(/"duration": 61/)).toBeInTheDocument()
})

test('collapsed by default; inModal hides "More Info"', async () => {
  signIn(makeUser('root'))
  const { user } = renderWithProviders(<LibraryFilesTable libraryItem={item} inModal />)
  await user.click(await screen.findByText('Library Files'))
  await openMenu(user, 'a.mp3')
  expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['Download', 'Delete'])
})

test("a missing item's Files tab table carries legacy's is-missing attribute; the item page's does not", async () => {
  signIn(makeUser('root'))
  const missing = { ...item, isMissing: true } as ItemPageLibraryItem
  const modal = renderWithProviders(<LibraryFilesTable libraryItem={missing} expanded inModal />)
  const root = (await screen.findByText('cover.jpg')).closest('.my-2') as HTMLElement
  expect(root).toHaveAttribute('is-missing', 'true')
  // Nothing else changes: the files still list
  expect(screen.getByText('a.mp3')).toBeInTheDocument()
  modal.unmount()

  renderWithProviders(<LibraryFilesTable libraryItem={missing} expanded />)
  expect((await screen.findByText('cover.jpg')).closest('.my-2')).not.toHaveAttribute('is-missing')
})
