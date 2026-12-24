import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { User } from '@/api/types/user'
import { useSession } from '@/stores/session'
import { renderWithProviders } from './render'

function Username() {
  const user = useSession((s) => s.user)
  return <p>{user ? `Signed in as ${user.username}` : 'Signed out'}</p>
}

test('renders a component reading useSession with a seeded user', async () => {
  renderWithProviders(<Username />, { session: { user: { id: 'u1', username: 'root' } as User } })
  expect(await screen.findByText('Signed in as root')).toBeInTheDocument()
})

test('stores are reset between tests', async () => {
  renderWithProviders(<Username />)
  expect(await screen.findByText('Signed out')).toBeInTheDocument()
})
