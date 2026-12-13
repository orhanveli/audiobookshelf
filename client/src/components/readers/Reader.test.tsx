import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useEffect, useImperativeHandle } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useHotkeys } from '@/lib/hotkeys'
import { useUiStore } from '@/stores/ui'
import { renderWithProviders } from '@/test/render'
import { ebookFormatOf, ebookTypeOf, Reader, type ReaderProps, type TocChapter } from './Reader'
import { ebookItem } from './reader-fixtures'

const h = vi.hoisted(() => ({ next: vi.fn(), prev: vi.fn(), chapters: vi.fn(() => [] as TocChapter[]) }))

function FakeReader({ ref, onMounted }: ReaderProps) {
  useImperativeHandle(ref, () => ({ next: h.next, prev: h.prev, getChapters: h.chapters }))
  useEffect(() => onMounted?.(), [onMounted])
  return <div data-testid="fake-reader" />
}
vi.mock('./EpubReader', () => ({ EpubReader: FakeReader }))
vi.mock('./PdfReader', () => ({ PdfReader: FakeReader }))
vi.mock('./ComicReader', () => ({ ComicReader: FakeReader }))
vi.mock('./MobiReader', () => ({ MobiReader: FakeReader }))

describe('format selection', () => {
  it.each([
    ['epub', 'epub'],
    ['mobi', 'mobi'],
    ['azw3', 'mobi'],
    ['pdf', 'pdf'],
    ['cbz', 'comic'],
    ['cbr', 'comic'],
    ['txt', null]
  ])('ebookFormat %s opens the %s reader', (format, type) => {
    expect(ebookTypeOf(ebookFormatOf(ebookItem(format), null))).toBe(type)
  })

  it('a supplementary file uses its extension', () => {
    expect(ebookFormatOf(ebookItem('epub', '.CBZ'), 'sup1')).toBe('cbz')
    expect(ebookFormatOf(ebookItem('epub'), 'missing')).toBeNull()
  })

  it('an item without an ebook file has no format', () => {
    expect(ebookFormatOf(ebookItem(null), null)).toBeNull()
  })
})

function openReader(format = 'epub') {
  useUiStore.getState().openReader({ libraryItem: ebookItem(format), keepProgress: true, fileId: null })
  return renderWithProviders(<Reader />)
}

describe('Reader', () => {
  it('shows the title and author and closes on Escape', async () => {
    openReader()
    expect(await screen.findByTestId('fake-reader')).toBeInTheDocument()
    expect(screen.getByText('A Book')).toBeInTheDocument()
    act(() => bus.emit('reader-hotkey', 'Escape'))
    expect(useUiStore.getState().reader).toBeNull()
    expect(screen.queryByTestId('fake-reader')).not.toBeInTheDocument()
  })

  it('ArrowRight and ArrowLeft page the reader', async () => {
    openReader('pdf')
    await screen.findByTestId('fake-reader')
    act(() => bus.emit('reader-hotkey', 'ArrowRight'))
    act(() => bus.emit('reader-hotkey', 'ArrowLeft'))
    expect(h.next).toHaveBeenCalledTimes(1)
    expect(h.prev).toHaveBeenCalledTimes(1)
  })

  it('a quick swipe left over 60 px goes to the next page; a short or vertical one does nothing', async () => {
    const now = vi.spyOn(Date, 'now')
    openReader()
    await screen.findByTestId('fake-reader')
    const swipe = (t0: number, from: [number, number], to: [number, number], t1 = t0 + 200) => {
      now.mockReturnValue(t0)
      fireEvent.touchStart(document.body, { touches: [{ screenX: from[0], screenY: from[1], identifier: 0 }] })
      now.mockReturnValue(t1)
      fireEvent.touchEnd(document.body, { changedTouches: [{ screenX: to[0], screenY: to[1], identifier: 0 }] })
    }
    swipe(10_000, [300, 100], [200, 110])
    expect(h.next).toHaveBeenCalledTimes(1)
    swipe(20_000, [300, 100], [250, 100]) // 50 px
    swipe(30_000, [300, 100], [200, 300]) // mostly vertical
    swipe(40_000, [300, 100], [100, 100], 41_500) // too slow
    expect(h.next).toHaveBeenCalledTimes(1)
    swipe(50_000, [100, 100], [300, 100])
    expect(h.prev).toHaveBeenCalledTimes(1)
  })

  it('stores changed settings in localStorage ereaderSettings with the legacy shape', async () => {
    localStorage.setItem('ereaderSettings', JSON.stringify({ theme: 'sepia', fontScale: 120 }))
    const { user } = openReader()
    await screen.findByTestId('fake-reader')
    expect(document.getElementById('reader')).toHaveAttribute('data-theme', 'sepia')
    await user.click(screen.getByRole('button', { name: 'Ereader settings' }))
    await user.click(await screen.findByRole('button', { name: 'Light' }))
    expect(JSON.parse(localStorage.getItem('ereaderSettings')!)).toEqual({ theme: 'light', font: 'serif', fontScale: 120, lineSpacing: 115, fontBoldness: 100, spread: 'auto', textStroke: 0 })
    expect(document.getElementById('reader')).toHaveAttribute('data-theme', 'light')
  })

  it('non-epub readers always use the dark theme and have no table of contents or settings', async () => {
    localStorage.setItem('ereaderSettings', JSON.stringify({ theme: 'sepia' }))
    openReader('cbz')
    await screen.findByTestId('fake-reader')
    expect(document.getElementById('reader')).toHaveAttribute('data-theme', 'dark')
    expect(screen.queryByRole('button', { name: 'Ereader settings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Table of contents menu' })).not.toBeInTheDocument()
  })
})

describe('Reader with the app hotkeys', () => {
  function WithHotkeys() {
    useHotkeys()
    return <Reader />
  }

  it('Escape with the settings modal open closes only the modal (legacy: the modal tier takes Escape)', async () => {
    useUiStore.getState().openReader({ libraryItem: ebookItem('epub'), keepProgress: true, fileId: null })
    const { user } = renderWithProviders(<WithHotkeys />)
    await screen.findByTestId('fake-reader')
    await user.click(screen.getByRole('button', { name: 'Ereader settings' }))
    await screen.findByRole('button', { name: 'Light' })
    ;(document.activeElement as HTMLElement | null)?.blur()
    // useHotkeys reads keyCode, which user-event leaves at 0.
    fireEvent.keyDown(document.body, { key: 'Escape', keyCode: 27 })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Light' })).not.toBeInTheDocument())
    expect(useUiStore.getState().reader).not.toBeNull()
  })

  it('Escape with focus on a settings button keeps the reader open', async () => {
    useUiStore.getState().openReader({ libraryItem: ebookItem('epub'), keepProgress: true, fileId: null })
    const { user } = renderWithProviders(<WithHotkeys />)
    await screen.findByTestId('fake-reader')
    await user.click(screen.getByRole('button', { name: 'Ereader settings' }))
    await user.click(await screen.findByRole('button', { name: 'Sepia' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape', keyCode: 27 })
    await new Promise((r) => setTimeout(r, 50))
    expect(useUiStore.getState().reader).not.toBeNull()
  })
})

it("a reopened reader shows the previous book's chapters in the TOC until it is toggled (legacy kept them)", async () => {
  const chapter = (title: string) => ({ title, subitems: [], href: title, cfi: '', start: 0, end: null, id: null, searchResults: [] })
  h.chapters.mockReturnValue([chapter('First book chapter')])
  const { user } = openReader()
  await screen.findByTestId('fake-reader')
  await user.click(screen.getByRole('button', { name: 'Table of contents menu' }))
  expect(screen.getByText('First book chapter')).toBeInTheDocument()
  act(() => useUiStore.getState().closeReader())
  h.chapters.mockReturnValue([chapter('Second book chapter')])
  act(() => useUiStore.getState().openReader({ libraryItem: ebookItem('epub'), keepProgress: true, fileId: null }))
  await screen.findByTestId('fake-reader')
  expect(screen.getByText('First book chapter')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close table of contents' }))
  await user.click(screen.getByRole('button', { name: 'Table of contents menu' }))
  expect(screen.getByText('Second book chapter')).toBeInTheDocument()
})
