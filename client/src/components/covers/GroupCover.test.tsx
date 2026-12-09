import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { GroupCover } from './GroupCover'

const book = (id: string) => ({ id, updatedAt: 1, media: { coverPath: `/c/${id}.jpg`, metadata: {} } }) as unknown as LibraryItem

describe('GroupCover', () => {
  it('probes the covers once per set of covers, not on every parent render', async () => {
    const created = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const RealImage = globalThis.Image
    globalThis.Image = class extends RealImage {
      constructor() {
        super()
        created()
        queueMicrotask(() => this.onerror?.(new Event('error')))
      }
    }
    try {
      const props = { id: 's1', name: 'Series', width: 240, height: 192, bookCoverAspectRatio: 1.6 }
      const { rerender } = render(<GroupCover {...props} bookItems={[book('a'), book('b')]} />)
      expect(await screen.findAllByAltText('Series, Cover')).toHaveLength(2)
      rerender(<GroupCover {...props} bookItems={[book('a'), book('b')]} />)
      rerender(<GroupCover {...props} bookItems={[book('a'), book('b')]} />)
      expect(created).toHaveBeenCalledTimes(2)
      rerender(<GroupCover {...props} bookItems={[book('a'), book('c')]} />)
      await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(4))
      // Legacy logs each failed cover probe.
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledTimes(4))
    } finally {
      globalThis.Image = RealImage
    }
  })

  it('shows the name without covers', async () => {
    render(<GroupCover id="s1" name="Empty Series" width={240} height={192} bookCoverAspectRatio={1.6} bookItems={[]} />)
    expect(await screen.findByText('Empty Series')).toBeInTheDocument()
  })
})
