import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test } from 'vitest'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './stats'

const stats = {
  totalItems: 4,
  totalAuthors: 2,
  totalGenres: 1,
  totalDuration: 36000,
  totalSize: 2048,
  numAudioTracks: 8,
  longestItems: [{ id: 'li1', title: 'Long Book', duration: 18000 }],
  largestItems: [{ id: 'li1', title: 'Long Book', size: 1536 }],
  authorsWithCount: [{ id: 'au1', name: 'Ann', count: 3 }],
  genresWithCount: [{ genre: 'Sci Fi', count: 1 }]
}

describe('library stats page', () => {
  test('renders the top lists from /stats', async () => {
    setupLibrary()
    server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/stats`), () => HttpResponse.json(stats)))
    renderWithProviders(<Page />)
    expect(await screen.findByRole('link', { name: 'Sci Fi' })).toHaveAttribute('href', '/library/library-123/bookshelf?filter=genres.U2NpIEZp')
    expect(screen.getByText('25 %')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ann' })).toHaveAttribute('href', '/author/au1')
    expect(screen.getAllByRole('link', { name: 'Long Book' })[0]).toHaveAttribute('href', '/item/li1')
    expect(screen.getByText('5.0')).toBeInTheDocument()
    expect(screen.getByText('1.54 KB')).toBeInTheDocument()
  })

  test('an empty library shows the empty messages', async () => {
    setupLibrary()
    server.use(http.get(apiPath(`/api/libraries/${LIBRARY_ID}/stats`), () => HttpResponse.json({ ...stats, totalItems: 0, longestItems: [], largestItems: [], authorsWithCount: [], genresWithCount: [] })))
    renderWithProviders(<Page />)
    expect(await screen.findByText('No Genres')).toBeInTheDocument()
    expect(screen.getAllByText('No Items')).toHaveLength(2)
  })
})
