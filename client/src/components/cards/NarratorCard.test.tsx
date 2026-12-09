import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { NarratorCard } from './NarratorCard'

// cypress/tests/components/cards/NarratorCard.cy.js
const narrator = { name: 'John Doe', numBooks: 5 }

describe('NarratorCard (cypress NarratorCard.cy.js)', () => {
  test('renders the narrator name and number of books', async () => {
    setupLibrary()
    renderWithProviders(<NarratorCard narrator={narrator} />)
    expect(await screen.findByTestId('name')).toHaveTextContent(/^John Doe$/)
    expect(screen.getByTestId('numBooks')).toHaveTextContent(/^5 Books$/)
    expect(screen.getByRole('link')).toHaveAttribute('href', '/library/library-123/bookshelf?filter=narrators.Sm9obiBEb2U%3D')
  })

  test('renders 1 book correctly', async () => {
    setupLibrary()
    renderWithProviders(<NarratorCard narrator={{ name: 'John Doe', numBooks: 1 }} width={200} height={150} />)
    expect(await screen.findByTestId('numBooks')).toHaveTextContent(/^1 Book$/)
  })

  test('renders the default name and num-books when narrator is not provided', async () => {
    setupLibrary()
    renderWithProviders(<NarratorCard width={200} height={150} />)
    expect((await screen.findByTestId('name')).textContent).toBe('')
    expect(screen.getByTestId('numBooks')).toHaveTextContent(/^0 Books$/)
  })

  test('has the correct width and height (the width prop is ignored like legacy)', async () => {
    setupLibrary()
    renderWithProviders(<NarratorCard narrator={narrator} />)
    expect(await screen.findByTestId('card')).toHaveStyle({ width: '150px', height: '100px' })
  })

  test('has the correct font sizes', async () => {
    setupLibrary()
    renderWithProviders(<NarratorCard narrator={narrator} />)
    expect((await screen.findByTestId('name')).style.fontSize).toBe('0.75em')
    expect(screen.getByTestId('numBooks').style.fontSize).toBe('0.65em')
    expect(screen.getByTestId('card').style.fontSize).toBe('1rem')
  })
})
