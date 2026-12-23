import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { queryClient } from '@/api/query-client'
import { openExternalLinksInNewTab } from '@/lib/external-links'
import { configureHttp } from '@/lib/http'
import { initLanguage } from '@/lib/i18n'
import { takeOidcToken } from '@/lib/oidc-token'
import { router } from '@/router'
import '@/styles/index.css'

takeOidcToken()
openExternalLinksInNewTab()
// Legacy plugins/i18n.js applied localStorage `lang` at start-up.
void initLanguage()
// Legacy axios interceptor: a failed token refresh lands on /login (no `redirect`).
configureHttp({ onAuthFailure: () => void router.navigate({ to: '/login' }) })

const root = document.getElementById('app')
if (!root) throw new Error('#app element missing from index.html')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
)
