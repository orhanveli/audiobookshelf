import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { setAuthorMatching } from '@/api/bookshelf'
import type { Author } from '@/api/types/misc'
import { toast } from '@/lib/toast'
import { makeUser } from '@/test/app'
import { setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { AuthorCard } from './AuthorCard'

// cypress/tests/components/cards/AuthorCard.cy.js
const author = { id: '1', name: 'John Doe', numBooks: 5, asin: null, imagePath: null, updatedAt: 0 } as unknown as Author

async function renderCard(props: { nameBelow?: boolean } = {}) {
  const result = renderWithProviders(<AuthorCard author={author} {...props} />)
  await screen.findByTestId('card')
  return result
}

function matchReturns(body: Record<string, unknown>) {
  const posted = vi.fn()
  server.use(
    http.post(apiPath('/api/authors/1/match'), async ({ request }) => {
      posted(await request.json())
      return HttpResponse.json(body)
    })
  )
  return posted
}

describe('AuthorCard (cypress AuthorCard.cy.js)', () => {
  test('renders the component', async () => {
    setupLibrary({ library: { provider: 'audible.us' } })
    await renderCard()
    expect(screen.getByTestId('textInline')).toBeVisible()
    expect(screen.getByTestId('match')).not.toBeVisible()
    expect(screen.getByTestId('edit')).not.toBeVisible()
    expect(screen.getByTestId('nameBelow')).not.toBeVisible()
    expect(screen.getByTestId('imageArea')).toHaveStyle({ height: '192px' })
    expect(screen.getByTestId('root')).toHaveStyle({ minWidth: `${192 * 0.8}px`, maxWidth: `${192 * 0.8}px` })
    expect(screen.getByTestId('textInline')).toHaveTextContent('John Doe5 Books')
  })

  test('renders the component with the author name below', async () => {
    setupLibrary()
    await renderCard({ nameBelow: true })
    expect(screen.getByTestId('textInline')).not.toBeVisible()
    expect(screen.getByTestId('match')).not.toBeVisible()
    expect(screen.getByTestId('edit')).not.toBeVisible()
    expect(screen.getByTestId('nameBelow')).toBeVisible()
    expect(screen.getByTestId('nameBelow')).toHaveTextContent(/^John Doe$/)
  })

  test('renders quick-match and edit buttons on mouse hover', async () => {
    setupLibrary()
    await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    expect(screen.getByTestId('match')).toBeVisible()
    expect(screen.getByTestId('edit')).toBeVisible()
    fireEvent.mouseLeave(screen.getByTestId('card'))
    expect(screen.getByTestId('match')).not.toBeVisible()
    expect(screen.getByTestId('edit')).not.toBeVisible()
  })

  test('renders the component with spinner while searching', async () => {
    setupLibrary()
    setAuthorMatching('1', true)
    await renderCard()
    expect(screen.getByTestId('textInline')).not.toBeVisible()
    expect(screen.getByTestId('match')).not.toBeVisible()
    expect(screen.getByTestId('edit')).not.toBeVisible()
    expect(screen.getByTestId('spinner')).toBeVisible()
  })

  test('toasts after quick match with no updates', async () => {
    setupLibrary({ library: { provider: 'audible.uk' } })
    const posted = matchReturns({ updated: false, author: { name: 'John Doe' } })
    const info = vi.spyOn(toast, 'info')
    const success = vi.spyOn(toast, 'success')
    const error = vi.spyOn(toast, 'error')
    const { user } = await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    await user.click(screen.getByTestId('match'))
    await waitFor(() => expect(info).toHaveBeenCalledWith('No updates necessary'))
    expect(posted).toHaveBeenCalledWith({ q: 'John Doe', region: 'uk' })
    expect(screen.getByTestId('spinner')).not.toBeVisible()
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('toasts after quick match with updates and no image', async () => {
    setupLibrary()
    matchReturns({ updated: true, author: { name: 'John Doe' } })
    const success = vi.spyOn(toast, 'success')
    const { user } = await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    await user.click(screen.getByTestId('match'))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Author updated (no image found)'))
    expect(screen.getByTestId('spinner')).not.toBeVisible()
  })

  test('toasts after quick match with updates including image', async () => {
    setupLibrary()
    matchReturns({ updated: true, author: { name: 'John Doe', imagePath: 'path/to/image' } })
    const success = vi.spyOn(toast, 'success')
    const { user } = await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    await user.click(screen.getByTestId('match'))
    await waitFor(() => expect(success).toHaveBeenCalledWith('Author updated'))
  })

  test('a user who cannot update gets no buttons; the card links to the author', async () => {
    setupLibrary({ user: makeUser('user') })
    await renderCard()
    fireEvent.mouseOver(screen.getByTestId('card'))
    expect(screen.getByTestId('match')).not.toBeVisible()
    expect(screen.getByTestId('edit')).not.toBeVisible()
    expect(screen.getByRole('link')).toHaveAttribute('href', '/author/1')
  })

  test('renders without an author, like the bookshelf measuring card (legacy default null)', async () => {
    setupLibrary()
    renderWithProviders(<AuthorCard author={null} />)
    expect(await screen.findByTestId('card')).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute('href', '/author/')
  })
})
