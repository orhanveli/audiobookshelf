import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { useSession } from '@/stores/session'
import { server } from './msw'

const stores = [useSession]

// jsdom has no scrollTo; the router's scroll restoration calls it on every navigation.
window.scrollTo = () => {}

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  localStorage.clear()
  for (const store of stores) store.setState(store.getInitialState(), true)
})
afterAll(() => server.close())
