import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import { useUiStore } from '@/stores/ui'
import { renderWithProviders } from '@/test/render'
import { BookCover } from './BookCover'

function item(coverPath: string | null, title = 'A Book', authors = ['Ann Author']): LibraryItem {
  return { id: 'li1', updatedAt: 1700, media: { coverPath, metadata: { title, authors: authors.map((name, i) => ({ id: `a${i}`, name })) } } } as unknown as LibraryItem
}

const wrapper = () => document.querySelector<HTMLElement>('[data-testid="book-cover"]')!

describe('BookCover', () => {
  it('loads the cover from the item cover URL with ?ts=', async () => {
    renderWithProviders(<BookCover libraryItem={item('/m/cover.jpg')} width={120} bookCoverAspectRatio={1.6} />)
    const img = await screen.findByRole('img')
    expect(img).toHaveAttribute('src', `${routerBasePath}/api/items/li1/cover?ts=1700`)
    expect(img.style.opacity).toBe('0')
    fireEvent.load(img)
    expect(img.style.opacity).toBe('1')
  })

  it('an image error shows the legacy Invalid Cover placeholder', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    renderWithProviders(<BookCover libraryItem={item('/m/cover.jpg')} width={120} bookCoverAspectRatio={1.6} />)
    fireEvent.error(await screen.findByRole('img'))
    expect(screen.getByText('Invalid Cover')).toBeInTheDocument()
    expect(document.querySelector(`img[src="${routerBasePath}/Logo.png"]`)).not.toBeNull()
  })

  // Legacy also shows the full title in the loading overlay; the placeholder title is the coloured one.
  const placeholderTitle = (text: string) => screen.getAllByText(text).find((p) => p.style.color)!

  it('sizes 1.6 covers from a 120px base and square covers from 192px', async () => {
    const { unmount } = renderWithProviders(<BookCover libraryItem={item(null, 'Title')} width={240} bookCoverAspectRatio={1.6} />)
    await screen.findAllByText('Title')
    expect(wrapper().style.width).toBe('240px')
    expect(wrapper().style.height).toBe('384px')
    // sizeMultiplier 2: title 1.5rem, padding 1.6rem
    expect(placeholderTitle('Title').style.fontSize).toBe('1.5rem')
    expect(placeholderTitle('Title').parentElement!.parentElement!.style.padding).toBe('1.6rem')
    unmount()

    renderWithProviders(<BookCover libraryItem={item(null, 'Square')} width={192} bookCoverAspectRatio={1} />)
    await screen.findAllByText('Square')
    expect(wrapper().style.height).toBe('192px')
    // sizeMultiplier 1: title 0.75rem, author 0.6rem
    expect(placeholderTitle('Square').style.fontSize).toBe('0.75rem')
    expect(screen.getByText('Ann Author').style.fontSize).toBe('0.6rem')
  })

  it('without a cover shows the trimmed title and author over the placeholder', async () => {
    renderWithProviders(<BookCover libraryItem={item(null, 'x'.repeat(61), ['y'.repeat(31)])} width={120} bookCoverAspectRatio={1.6} />)
    expect(await screen.findByText(`${'x'.repeat(57)}...`)).toBeInTheDocument()
    expect(screen.getByText(`${'y'.repeat(27)}...`)).toBeInTheDocument()
    expect(screen.getByRole('img')).toHaveAttribute('src', `${routerBasePath}/book_placeholder.jpg`)
  })

  it('expandOnClick opens the raw cover preview', async () => {
    const { user } = renderWithProviders(<BookCover libraryItem={item('/m/cover.jpg')} width={120} bookCoverAspectRatio={1.6} expandOnClick />)
    await user.click(await screen.findByRole('img'))
    expect(useUiStore.getState().modals.rawCover).toEqual({ kind: 'rawCover', url: `${routerBasePath}/api/items/li1/cover?ts=1700&raw=1` })
  })
})
