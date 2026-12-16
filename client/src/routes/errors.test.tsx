import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'

vi.mock('socket.io-client', () => fakeSocketModule())
vi.mock('@/pages/oops', () => ({
  Page: () => {
    throw new Error('kaboom')
  }
}))

// Legacy `layouts/error.vue` replaced the whole layout (no app bar), for page errors and unknown paths alike.
test('an uncaught page error shows the error screen instead of the app layout', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  useAppHandlers()
  signIn()
  renderApp('/oops?message=x')
  expect(await screen.findByText('kaboom')).toBeInTheDocument()
  expect(screen.getByText('500')).toBeInTheDocument()
  expect(screen.queryByRole('toolbar', { name: 'Appbar' })).toBeNull()
  expect(document.body.classList.contains('no-bars')).toBe(true)
})

test('an unknown path shows the 404 screen instead of the app layout', async () => {
  useAppHandlers()
  signIn()
  renderApp('/no/such/page')
  expect(await screen.findByText('This page could not be found')).toBeInTheDocument()
  expect(screen.queryByRole('toolbar', { name: 'Appbar' })).toBeNull()
})
