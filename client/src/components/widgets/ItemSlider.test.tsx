import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useUiStore } from '@/stores/ui'
import { makeBook, setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { ItemSlider } from './ItemSlider'

// cypress/tests/components/cards/ItemSlider.cy.js: a 500px wide viewport; each item takes its width plus `space-x-4e`.
const items = {
  narrators: [
    { name: 'John Doe', numBooks: 5 },
    { name: 'Jane Doe', numBooks: 3 },
    { name: 'Jack Doe', numBooks: 1 },
    { name: 'Jill Doe', numBooks: 7 }
  ],
  authors: [
    { id: '1', name: 'John Doe', numBooks: 5 },
    { id: '2', name: 'Jane Doe', numBooks: 3 },
    { id: '3', name: 'Jack Doe', numBooks: 1 },
    { id: '4', name: 'Jill Doe', numBooks: 7 }
  ]
}

let scrollLeft = 0
beforeEach(() => {
  scrollLeft = 0
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'slider' ? 500 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'slider' ? this.querySelectorAll('[data-testid="item"]').length * 166 - 16 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(() => scrollLeft)
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'set').mockImplementation((v: number) => {
    scrollLeft = v
  })
})
afterEach(() => vi.restoreAllMocks())

describe('ItemSlider (cypress ItemSlider.cy.js)', () => {
  test('renders a narrators slider', async () => {
    setupLibrary()
    renderWithProviders(<ItemSlider title={<p className="font-semibold text-gray-100">narrators</p>} items={items.narrators} shelfId="shelf-123" type="narrators" />)
    expect(await screen.findAllByTestId('item')).toHaveLength(4)
    expect(screen.getByTestId('leftScrollButton')).toBeVisible()
    expect(screen.getByTestId('leftScrollButton')).not.toHaveClass('text-gray-300')
    expect(screen.getByTestId('rightScrollButton')).toBeVisible()
    expect(screen.getByTestId('rightScrollButton')).toHaveClass('text-gray-300')
  })

  test('renders an authors slider', async () => {
    setupLibrary()
    renderWithProviders(<ItemSlider title="authors" items={items.authors} shelfId="shelf-123" type="authors" />)
    expect(await screen.findAllByTestId('item')).toHaveLength(4)
    expect(screen.getByTestId('leftScrollButton')).not.toHaveClass('text-gray-300')
    expect(screen.getByTestId('rightScrollButton')).toHaveClass('text-gray-300')
  })

  test('hides the scroll button when all items are visible', async () => {
    setupLibrary()
    renderWithProviders(<ItemSlider title="narrators" items={items.narrators.slice(0, 2)} shelfId="shelf-123" type="narrators" />)
    expect(await screen.findAllByTestId('item')).toHaveLength(2)
    expect(screen.queryByTestId('leftScrollButton')).toBeNull()
    expect(screen.queryByTestId('rightScrollButton')).toBeNull()
  })
})

describe('ItemSlider behaviour', () => {
  test('scroll right moves one width, capped at the end; scroll left returns', async () => {
    setupLibrary()
    const { user } = renderWithProviders(<ItemSlider title="narrators" items={items.narrators} type="narrators" />)
    await user.click(await screen.findByTestId('rightScrollButton'))
    expect(scrollLeft).toBe(148)
    fireEvent.scroll(screen.getByTestId('slider'))
    expect(screen.getByTestId('leftScrollButton')).toHaveClass('text-gray-300')
    expect(screen.getByTestId('rightScrollButton')).not.toHaveClass('text-gray-300')
    await user.click(screen.getByTestId('leftScrollButton'))
    expect(scrollLeft).toBe(0)
  })

  test('book items render book cards; edit sets the bookshelf ids and opens the item modal', async () => {
    setupLibrary()
    const { user } = renderWithProviders(<ItemSlider title="Recently Added" items={[makeBook(), makeBook({ id: '2' })]} type="book" />)
    expect(await screen.findAllByTestId('title')).toHaveLength(2)
    fireEvent.mouseOver(document.getElementById('book-card-0') as HTMLElement)
    await user.click(screen.getAllByTestId('editButton')[0])
    expect(useUiStore.getState().bookshelfBookIds).toEqual(['1', '2'])
    expect(useUiStore.getState().modals.editItem).toMatchObject({ kind: 'editItem', tab: 'details', libraryItem: { id: '1' } })
  })
})
