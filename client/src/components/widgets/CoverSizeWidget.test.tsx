import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test } from 'vitest'
import { updateUserSettings, useUserSettings } from '@/stores/user-settings'
import { CoverSizeWidget } from './CoverSizeWidget'

describe('CoverSizeWidget', () => {
  test('steps through the legacy sizes and stops at both ends', async () => {
    const user = userEvent.setup()
    updateUserSettings({ bookshelfCoverSize: 200 })
    render(<CoverSizeWidget />)
    expect(screen.getByText('200')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Increase Cover Size'))
    expect(useUserSettings.getState().settings.bookshelfCoverSize).toBe(220)
    expect(screen.getByLabelText('Increase Cover Size')).toHaveClass('text-gray-400')
    await user.click(screen.getByLabelText('Increase Cover Size'))
    expect(screen.getByText('220')).toBeInTheDocument()
    updateUserSettings({ bookshelfCoverSize: 60 })
    expect(await screen.findByText('60')).toBeInTheDocument()
    expect(screen.getByLabelText('Decrease Cover Size')).toHaveClass('text-gray-400')
    await user.click(screen.getByLabelText('Decrease Cover Size'))
    expect(useUserSettings.getState().settings.bookshelfCoverSize).toBe(60)
  })
})
