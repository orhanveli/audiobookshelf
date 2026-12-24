import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { setupLibrary } from '@/test/bookshelf'
import { renderWithProviders } from '@/test/render'
import { PreviewIcons } from './PreviewIcons'

describe('PreviewIcons', () => {
  test('book library: items, hours, authors, size and tracks', async () => {
    setupLibrary()
    renderWithProviders(<PreviewIcons libraryStats={{ totalItems: 1234, totalAuthors: 56, totalDuration: 3600 * 100.4, totalSize: 1_500_000_000, numAudioTracks: 789 } as never} />)
    expect(await screen.findByText('1,234')).toBeInTheDocument()
    expect(screen.getByText('100')).toBeInTheDocument()
    expect(screen.getByText('Overall Hours')).toBeInTheDocument()
    expect(screen.getByText('56')).toBeInTheDocument()
    expect(screen.getByText('1.5')).toBeInTheDocument()
    expect(screen.getByText('Size (GB)')).toBeInTheDocument()
    expect(screen.getByText('789')).toBeInTheDocument()
  })

  test('podcast library with 10,000+ hours shows days and no authors', async () => {
    setupLibrary({ library: { mediaType: 'podcast' } })
    renderWithProviders(<PreviewIcons libraryStats={{ totalItems: 1, totalDuration: 3600 * 24 * 500, totalSize: 0, numAudioTracks: 0 } as never} />)
    expect(await screen.findByText('500')).toBeInTheDocument()
    expect(screen.getByText('Overall Days')).toBeInTheDocument()
    expect(screen.queryByText('Authors')).toBeNull()
  })
})
