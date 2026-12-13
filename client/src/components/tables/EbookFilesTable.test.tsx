import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import { useUiStore } from '@/stores/ui'
import { makeUser, signIn, useAppHandlers } from '@/test/app'
import { server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EbookFilesTable } from './EbookFilesTable'

const meta = (filename: string) => ({ filename, ext: '.epub', path: `/books/b/${filename}`, relPath: filename, size: 2048, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 })
const item = {
  id: 'li1',
  libraryId: 'lib1',
  mediaType: 'book',
  libraryFiles: [{ ino: 'eb1', metadata: meta('book.epub'), addedAt: 0, updatedAt: 0, fileType: 'ebook', isSupplementary: false }],
  media: { metadata: {} }
} as unknown as LibraryItem

test('Read opens the reader on that file without keeping progress', async () => {
  useAppHandlers()
  signIn(makeUser('root'))
  const { user } = renderWithProviders(<EbookFilesTable libraryItem={item} />)
  await user.click(await screen.findByText('Ebook Files'))

  const row = screen.getByText('book.epub', { exact: false }).closest('tr') as HTMLElement
  await user.click(row.querySelector('button:not([aria-label="More"])') as HTMLElement)
  expect(useUiStore.getState().reader).toEqual({ libraryItem: item, keepProgress: false, fileId: 'eb1' })
})

test('Set as supplementary PATCHes the ebook status', async () => {
  useAppHandlers()
  signIn(makeUser('root'))
  const patched = vi.fn()
  server.use(
    http.patch(routerBasePath + '/api/items/li1/ebook/eb1/status', () => {
      patched()
      return HttpResponse.json({})
    })
  )
  const { user } = renderWithProviders(<EbookFilesTable libraryItem={item} />)
  await user.click(await screen.findByText('Ebook Files'))

  const row = screen.getByText('book.epub', { exact: false }).closest('tr') as HTMLElement
  await user.click(row.querySelector('button[aria-label="More"]') as HTMLElement)
  await user.click(await screen.findByRole('menuitem', { name: 'Set as supplementary' }))
  await waitFor(() => expect(patched).toHaveBeenCalledTimes(1))
})
