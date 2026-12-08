import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { authorize, getStatus, login } from '@/api/auth'
import type { AuthResponse } from '@/api/types/user'
import { BlankLayout } from '@/components/app/BlankLayout'
import { Btn } from '@/components/ui/Btn'
import { TextInput } from '@/components/ui/TextInput'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Alert } from '@/components/widgets/Alert'
import { routerBasePath } from '@/config'
import { browser } from '@/lib/browser'
import { ApiError, api } from '@/lib/http'
import { setServerLanguageCode, useStrings } from '@/lib/i18n'
import { isAdminOrUp, isRoot } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { session } from '@/stores/session'

const route = getRouteApi('/login')

/** Drops a query key from the address bar and the history entry (legacy `login.vue` did this for `error`). */
function removeQueryParam(key: string): void {
  const url = new URL(window.location.href)
  url.searchParams.delete(key)
  window.history.replaceState({ ...window.history.state, path: url.href }, '', url.href)
}

/**
 * An in-app path only: `navigate({ href })` would leave the app for `https://…`, `//host` or `/\host` (legacy's router never
 * did). Tabs and newlines are refused too: the URL parser drops them, so `/<tab>/host` would read as `//host`.
 */
const isAppPath = (p: string) => /^\/(?![/\\])/.test(p) && !/[\t\n\r]/.test(p)

const errorData = (error: unknown) => (error instanceof ApiError ? error.data || 'Unknown Error' : 'Unknown Error')

/** Legacy `pages/login.vue` (blank layout): stored-token check, server setup, local and OpenID login. */
export function Page() {
  const strings = useStrings()
  const navigate = useNavigate()
  const search = route.useSearch()
  const [error, setError] = useState<string | null>(null)
  const [criticalError, setCriticalError] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showInitScreen, setShowInitScreen] = useState(false)
  const [isInit, setIsInit] = useState(false)
  const [newRoot, setNewRoot] = useState({ username: 'root', password: '' })
  const [confirmPassword, setConfirmPassword] = useState('')
  const [paths, setPaths] = useState({ ConfigPath: '', MetadataPath: '' })
  const [loginLocal, setLoginLocal] = useState(true)
  const [loginOpenid, setLoginOpenid] = useState(false)
  const [authFormData, setAuthFormData] = useState<Record<string, unknown> | null>(null)
  const [showNewAuthSystemMessage, setShowNewAuthSystemMessage] = useState(false)
  const [showNewAuthSystemAdminMessage, setShowNewAuthSystemAdminMessage] = useState(false)
  const started = useRef(false)

  const openidAuthUri = `${routerBasePath}/auth/openid?callback=${location.href.split('?').shift()}`
  const openIDButtonText = (authFormData?.authOpenIDButtonText as string) || 'Login with OpenId'
  const loginCustomMessage = (authFormData?.authLoginCustomMessage as string) || null

  /** Legacy `setUser` + the `user` watcher: store the session, then leave for the redirect or the default library. */
  const setUser = (res: AuthResponse) => {
    session.getState().applyAuthResponse(res)
    const currentLibraryId = useLibraryStore.getState().currentLibraryId
    const user = session.getState().user
    if (!currentLibraryId) {
      // No libraries available to this user
      if (isRoot(user)) void navigate({ to: '/config/libraries', replace: true })
      else void navigate({ to: '/oops', search: { message: 'No libraries available' }, replace: true })
      return
    }
    const redirect = search.redirect
    // A user below admin only gets their own stats among the config pages.
    if (redirect && isAppPath(redirect) && (isAdminOrUp(user) || !redirect.startsWith('/config/') || redirect === '/config/stats')) {
      void navigate({ href: redirect, replace: true })
      return
    }
    void navigate({ to: '/library/$library', params: { library: currentLibraryId }, replace: true })
  }

  const checkAuth = async (): Promise<boolean> => {
    const token = localStorage.getItem('token')
    if (!token) return false
    setProcessing(true)
    session.getState().setAccessToken(token)
    try {
      const res = await authorize(token)
      // Force re-login if user is using an old token with no expiration
      if (res.user.isOldToken) {
        setUsername(res.user.username)
        setShowNewAuthSystemMessage(true)
        setShowNewAuthSystemAdminMessage(res.user.type === 'admin' || res.user.type === 'root')
        return false
      }
      setUser(res)
      return true
    } catch (err) {
      console.error('Authorize error', err)
      return false
    } finally {
      setProcessing(false)
    }
  }

  const updateLoginVisibility = (authMethods: string[], formData: Record<string, unknown> | null) => {
    if (search.error) {
      setError(search.error)
      removeQueryParam('error')
    }
    setLoginLocal(authMethods.includes('local') || !authMethods.length)
    if (authMethods.includes('openid')) {
      // Auto redirect unless ?autoLaunch=0, or when asked for with ?autoLaunch=1
      if ((formData?.authOpenIDAutoLaunch && search.autoLaunch !== '0') || search.autoLaunch == '1') browser.assign(openidAuthUri)
      setLoginOpenid(true)
    } else {
      setLoginOpenid(false)
    }
  }

  const checkStatus = async () => {
    setProcessing(true)
    try {
      const data = await getStatus()
      setIsInit(data.isInit)
      setShowInitScreen(!data.isInit)
      void setServerLanguageCode(data.language)
      if (!data.isInit) {
        setPaths({ ConfigPath: data.ConfigPath || '', MetadataPath: data.MetadataPath || '' })
      } else {
        setAuthFormData(data.authFormData)
        updateLoginVisibility(data.authMethods || [], data.authFormData)
      }
    } catch (err) {
      console.error('Status check failed', err)
      setCriticalError('Status check failed')
    } finally {
      setProcessing(false)
    }
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      // Token passed as query parameter after a successful OIDC login: stored, then removed from the address bar and history.
      if (search.accessToken) {
        localStorage.setItem('token', search.accessToken)
        removeQueryParam('accessToken')
      }
      if (localStorage.getItem('token') && (await checkAuth())) return // a valid user needs no status check
      await checkStatus()
    })()
    // Runs once on mount, like legacy `mounted`.
  }, [])

  const submitServerSetup = async (e: FormEvent) => {
    e.preventDefault()
    if (!newRoot.username || !newRoot.username.trim()) {
      toast.error(strings.ToastUserRootRequireName)
      return
    }
    if (newRoot.password !== confirmPassword) {
      toast.error(strings.ToastUserPasswordMismatch)
      return
    }
    if (!newRoot.password && !confirm('Are you sure you want to create the root user with no password?')) return
    setProcessing(true)
    const success = await api
      .post('/init', { newRoot: { ...newRoot } })
      .then(() => true)
      .catch((err) => {
        console.error('Failed', err)
        toast.error(String(errorData(err)))
        return false
      })
    if (!success) {
      setProcessing(false)
      return
    }
    browser.reload()
  }

  const submitForm = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setShowNewAuthSystemMessage(false)
    setShowNewAuthSystemAdminMessage(false)
    setProcessing(true)
    const authRes = await login(username, password).catch((err) => {
      console.error('Failed', err)
      setError(String(errorData(err)))
      return false as const
    })
    if (authRes && 'error' in authRes) setError(authRes.error)
    else if (authRes) setUser(authRes)
    setProcessing(false)
  }

  return (
    <BlankLayout>
      <div id="page-wrapper" className="w-full h-screen overflow-y-auto">
        <div className="absolute z-0 top-0 left-0 px-6 py-3">
          <div className="flex items-center">
            <img src={`${routerBasePath}/icon.svg`} alt="Audiobookshelf Logo" className="w-10 min-w-10 h-10" />
            <h1 className="text-xl ml-4 hidden lg:block hover:underline">audiobookshelf</h1>
          </div>
        </div>

        <div className="relative z-10 w-full flex h-full items-center justify-center">
          {criticalError ? (
            <div className="w-full max-w-md rounded-sm border border-error/25 bg-error/10 p-4">
              <p className="text-center text-lg font-semibold">{strings.MessageServerCouldNotBeReached}</p>
            </div>
          ) : showInitScreen ? (
            <div className="w-full max-w-lg px-4 md:px-8 pb-8 pt-4">
              <p className="text-3xl text-white text-center mb-4">Initial Server Setup</p>
              <div className="w-full h-px bg-white/10 my-4" />

              <form onSubmit={submitServerSetup}>
                <p className="text-lg font-semibold mb-2 pl-1 text-center">Create Root User</p>
                <TextInputWithLabel value={newRoot.username} onChange={(v) => setNewRoot((r) => ({ ...r, username: v.trim() }))} label="Username" autocomplete="username" disabled={processing} className="w-full mb-3 text-sm" />
                <TextInputWithLabel value={newRoot.password} onChange={(v) => setNewRoot((r) => ({ ...r, password: v }))} label="Password" type="password" autocomplete="new-password" disabled={processing} className="w-full mb-3 text-sm" />
                <TextInputWithLabel value={confirmPassword} onChange={setConfirmPassword} label="Confirm Password" type="password" autocomplete="new-password" disabled={processing} className="w-full mb-3 text-sm" />

                <p className="text-lg font-semibold mt-6 mb-2 pl-1 text-center">Directory Paths</p>
                <TextInputWithLabel value={paths.ConfigPath} label="Config Path" disabled className="w-full mb-3 text-sm" />
                <TextInputWithLabel value={paths.MetadataPath} label="Metadata Path" disabled className="w-full mb-3 text-sm" />

                <div className="w-full flex justify-end py-3">
                  <Btn type="submit" disabled={processing} color="bg-primary" className="leading-none">
                    {processing ? 'Initializing...' : strings.ButtonSubmit}
                  </Btn>
                </div>
              </form>
            </div>
          ) : isInit ? (
            <div className="w-full max-w-md px-8 pb-8 pt-4 lg:-mt-40">
              <div className="bg-bg rounded-md shadow-lg border border-white/5 p-4">
                <p className="text-2xl font-semibold text-center text-white mb-4">{strings.HeaderLogin}</p>

                <div className="w-full h-px bg-white/10 my-4" />

                {/* Admin-set HTML from the server's auth settings, rendered as legacy did. */}
                {loginCustomMessage && <p className="py-2 default-style mb-2" dangerouslySetInnerHTML={{ __html: loginCustomMessage }} />}

                {error && <p className="text-error text-center py-2">{error}</p>}

                {showNewAuthSystemMessage && (
                  <div className="mb-4">
                    <Alert type="warning">
                      <div>
                        <p>{strings.MessageAuthenticationSecurityMessage}</p>
                        {showNewAuthSystemAdminMessage && (
                          <a href="https://github.com/advplyr/audiobookshelf/discussions/4460" target="_blank" className="underline">
                            {strings.LabelMoreInfo}
                          </a>
                        )}
                      </div>
                    </Alert>
                  </div>
                )}

                <form onSubmit={submitForm} style={loginLocal ? undefined : { display: 'none' }}>
                  <label htmlFor="login-username" className="text-xs text-gray-300 uppercase">
                    {strings.LabelUsername}
                  </label>
                  <TextInput value={username} onChange={(v) => setUsername(v.trim())} autocomplete="username" disabled={processing} className="mb-3 w-full" inputId="login-username" inputName="username" />

                  <label htmlFor="login-password" className="text-xs text-gray-300 uppercase">
                    {strings.LabelPassword}
                  </label>
                  <TextInput value={password} onChange={(v) => setPassword(v.trim())} type="password" autocomplete="current-password" disabled={processing} className="w-full mb-3" inputId="login-password" inputName="password" />
                  <div className="w-full flex justify-end py-3">
                    <Btn type="submit" disabled={processing} color="bg-primary" className="leading-none">
                      {processing ? 'Checking...' : strings.ButtonSubmit}
                    </Btn>
                  </div>
                </form>

                {loginLocal && loginOpenid && <div className="w-full h-px bg-white/10 my-4" />}

                <div className="w-full flex py-3">
                  {loginOpenid && (
                    <a href={openidAuthUri} className="w-full abs-btn outline-hidden rounded-md shadow-md relative border border-gray-600 text-center bg-primary text-white px-8 py-2 leading-none">
                      {openIDButtonText}
                    </a>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </BlankLayout>
  )
}
