import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { Btn } from './Btn'

describe('Btn', () => {
  it('renders the legacy classes and calls onClick', async () => {
    const onClick = vi.fn()
    const { user } = renderWithProviders(<Btn onClick={onClick}>Save</Btn>)
    const btn = await screen.findByRole('button', { name: 'Save' })
    expect(btn).toHaveClass('abs-btn', 'rounded-md', 'shadow-md', 'relative', 'border', 'border-gray-600', 'text-white', 'bg-primary', 'px-8', 'py-2')
    await user.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('small, colour and explicit padding', async () => {
    renderWithProviders(
      <Btn small color="bg-success" paddingX={3} type="submit">
        Go
      </Btn>
    )
    const btn = await screen.findByRole('button', { name: 'Go' })
    expect(btn).toHaveClass('text-sm', 'bg-success', 'px-3', 'py-1')
    expect(btn).not.toHaveClass('px-4')
    expect(btn).toHaveAttribute('type', 'submit')
  })

  it('loading shows the spinner and blocks clicks', async () => {
    const onClick = vi.fn()
    const { user } = renderWithProviders(
      <Btn loading onClick={onClick}>
        Save
      </Btn>
    )
    const btn = await screen.findByRole('button', { name: 'Save' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveClass('text-white/0')
    expect(btn.querySelector('svg.animate-spin')).not.toBeNull()
    await user.click(btn)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('disabled adds the legacy not-allowed class (the .abs-btn:disabled overlay)', async () => {
    renderWithProviders(<Btn disabled>Nope</Btn>)
    const btn = await screen.findByRole('button', { name: 'Nope' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveClass('cursor-not-allowed')
  })

  it('to renders a router link under the base path', async () => {
    renderWithProviders(<Btn to="/config">Settings</Btn>)
    const link = await screen.findByRole('link', { name: 'Settings' })
    expect(link).toHaveAttribute('href', '/config')
    expect(link).toHaveClass('abs-btn', 'text-center')
  })

  it('to keeps a legacy query string', async () => {
    renderWithProviders(<Btn to="/audiobook/li1/manage?tool=m4b">Tools</Btn>)
    expect(await screen.findByRole('link', { name: 'Tools' })).toHaveAttribute('href', '/audiobook/li1/manage?tool=m4b')
  })
})
