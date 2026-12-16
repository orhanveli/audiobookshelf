import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { setDefaultOptions } from 'date-fns'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { queryClient } from '@/api/query-client'
import { useLanguage } from '@/lib/i18n'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import { useTaskProgress } from '@/stores/task-progress'
import { useUiStore } from '@/stores/ui'
import { useUserSettings } from '@/stores/user-settings'
import { server } from './msw'

const stores = [useSession, useUserSettings, useLibraryStore, usePlayerStore, useUiStore, usePresence, useTaskProgress, useLanguage] as unknown as StoreApi<unknown>[]

// findBy/waitFor default to 1 s, which CPU contention (parallel CI jobs, many local workers) exceeds; a real failure still fails, only later.
configure({ asyncUtilTimeout: 5000 })

// jsdom has no scrollTo; the router's scroll restoration calls it on every navigation.
window.scrollTo = () => {}
// jsdom lacks the pointer-capture, scrollIntoView and ResizeObserver APIs that Radix and Sonner call.
Element.prototype.setPointerCapture ??= () => {}
Element.prototype.releasePointerCapture ??= () => {}
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.scrollIntoView ??= () => {}
// jsdom's ElementInternals lacks form validation, which trix 2 calls.
if (typeof ElementInternals !== 'undefined') {
  ElementInternals.prototype.setValidity ??= () => {}
  ElementInternals.prototype.setFormValue ??= () => {}
}
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  vi.restoreAllMocks()
  localStorage.clear()
  queryClient.clear()
  for (const store of stores) store.setState(store.getInitialState(), true)
  setDefaultOptions({})
  document.documentElement.lang = 'en'
})
afterAll(() => server.close())
