import { screen, waitFor } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useUiStore } from '@/stores/ui'
import { renderWithProviders } from '@/test/render'
import { RawCoverPreviewModal } from './RawCoverPreviewModal'

test('shows the cover URL and closes on a click anywhere in it', async () => {
  useUiStore.getState().openGlobalModal({ kind: 'rawCover', url: '/api/items/li1/cover?raw=1' })
  const { user } = renderWithProviders(<RawCoverPreviewModal />)

  const img = await screen.findByRole('img')
  expect(img).toHaveAttribute('src', '/api/items/li1/cover?raw=1')
  await user.click(img)
  await waitFor(() => expect(useUiStore.getState().modals.rawCover).toBeFalsy())
})
