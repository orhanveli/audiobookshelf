import { useEffect, useState } from 'react'
import { useSearchProviders } from '@/api/search-providers'
import { updateServerSettings } from '@/api/settings'
import type { ServerSettings } from '@/api/types/server-settings'
import { SettingsContent } from '@/components/app/SettingsContent'
import { Dialog as PromptDialog } from '@/components/prompt/Dialog'
import { Btn } from '@/components/ui/Btn'
import { Dropdown } from '@/components/ui/Dropdown'
import { MultiSelect } from '@/components/ui/MultiSelect'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { Tooltip } from '@/components/ui/Tooltip'
import { Constants, dateFormats, timeFormats } from '@/lib/constants'
import { formatJsDate, formatJsTime } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, languageCodeOptions, setLanguageCode, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

const normalizePrefixes = (val: string[] | undefined) => [...new Set(val?.map((prefix) => prefix.trim().toLowerCase()) || [])]

/** A label with the legacy info icon whose tooltip carries the help text. */
function HelpLabel({ id, label, help }: { id: string; label: string; help: string }) {
  return (
    <Tooltip html text={help}>
      <p className="pl-4">
        <span id={id}>{label}</span> <span className="material-symbols icon-text">info</span>
      </p>
    </Tooltip>
  )
}

/** Legacy `pages/config/index.vue`: server settings. Non-admins are redirected by the parent route. */
export function Page() {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const providers = useSearchProviders().data?.booksCovers ?? []
  const [settings, setSettings] = useState<ServerSettings | null>(null)
  const [updating, setUpdating] = useState(false)
  const [isPurgingCache, setIsPurgingCache] = useState(false)
  const [savingPrefixes, setSavingPrefixes] = useState(false)
  const [hasPrefixesChanged, setHasPrefixesChanged] = useState(false)
  const [showConfirmPurgeCache, setShowConfirmPurgeCache] = useState(false)

  const initServerSettings = () => {
    if (!serverSettings) return setSettings(null)
    setSettings({ ...serverSettings, sortingPrefixes: [...(serverSettings.sortingPrefixes || [])], allowedOrigins: [...(serverSettings.allowedOrigins || [])] })
  }
  // Legacy initialised on mount and when the settings first arrived.
  useEffect(() => {
    if (!settings) initServerSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverSettings])

  if (!settings) return null

  const patchLocal = (patch: Partial<ServerSettings>) => setSettings((s) => (s ? { ...s, ...patch } : s))

  const update = async (payload: Partial<ServerSettings>) => {
    setUpdating(true)
    const response = await updateServerSettings(payload)
    setUpdating(false)
    if (response.error) {
      console.error('Failed to update server settins', response.error)
      toast.error(response.error)
      initServerSettings()
      return
    }
    // Updating language after save allows for re-rendering
    if (payload.language) void setLanguageCode(payload.language)
  }

  const updateKey = <K extends keyof ServerSettings>(key: K, val: ServerSettings[K]) => {
    patchLocal({ [key]: val } as Partial<ServerSettings>)
    void update({ [key]: val } as Partial<ServerSettings>)
  }

  const sortingPrefixesUpdated = (val: string[]) => {
    const prefixes = normalizePrefixes(val)
    patchLocal({ sortingPrefixes: prefixes })
    const serverPrefixes = serverSettings?.sortingPrefixes || []
    setHasPrefixesChanged(prefixes.some((p) => !serverPrefixes.includes(p)) || serverPrefixes.some((p) => !prefixes.includes(p)))
  }

  const updateSortingPrefixes = async () => {
    const prefixes = normalizePrefixes(settings.sortingPrefixes)
    if (!prefixes.length) return void toast.error(strings.ToastSortingPrefixesEmptyError)
    setSavingPrefixes(true)
    try {
      const data = await api.patch<{ rowsUpdated: number; serverSettings?: ServerSettings }>('/api/sorting-prefixes', { sortingPrefixes: prefixes })
      toast.success(getString('ToastSortingPrefixesUpdateSuccess', [data.rowsUpdated]))
      if (data.serverSettings) useSession.getState().setServerSettings(data.serverSettings)
      setHasPrefixesChanged(false)
    } catch (error) {
      console.error('Failed to update prefixes', error)
      toast.error(strings.ToastFailedToUpdate)
    }
    setSavingPrefixes(false)
  }

  const updateCorsOrigins = (val: string[]) => {
    const validOrigins: string[] = []
    let hasInvalid = false
    for (const origin of val) {
      const trimmedOrigin = origin.trim().toLowerCase()
      try {
        new URL(trimmedOrigin)
        validOrigins.push(trimmedOrigin)
      } catch {
        hasInvalid = true
      }
    }
    if (hasInvalid) toast.error(strings.ToastInvalidUrls)
    updateKey('allowedOrigins', validOrigins)
  }

  const purge = async (path: string, failedLog: string) => {
    setIsPurgingCache(true)
    try {
      await api.post(path)
      toast.success(strings.ToastCachePurgeSuccess)
    } catch (error) {
      console.error(failedLog, error)
      toast.error(strings.ToastCachePurgeFailed)
    }
    setIsPurgingCache(false)
  }

  const purgeItemsCache = () => useUiStore.getState().showConfirm({ message: strings.MessageConfirmPurgeItemsCache, allowHtml: true, type: 'yesNo', callback: (confirmed) => confirmed && void purge('/api/cache/items/purge', 'Failed to purge items cache') })

  const bookshelfView = (isStandard: boolean) => (isStandard ? Constants.BookshelfView.STANDARD : Constants.BookshelfView.DETAIL)
  const toggleRow = (label: string, help: string | null, id: string, value: boolean, onChange: (v: boolean) => void, extra?: React.ReactNode, rowClass = '') => (
    <div role={help ? 'article' : undefined} aria-label={help ?? undefined} className={`flex ${rowClass.includes('items-end') ? '' : 'items-center '}py-2 ${rowClass}`.trim()}>
      <ToggleSwitch label={help ? label : undefined} labeledBy={help ? undefined : id} value={value} disabled={updating} onChange={onChange} />
      {help ? (
        <HelpLabel id={id} label={label} help={help} />
      ) : (
        <p aria-hidden="true" className="pl-4">
          {label}
        </p>
      )}
      {extra}
    </div>
  )

  return (
    <div>
      <SettingsContent headerText={strings.HeaderSettings}>
        <div className="lg:flex">
          <div className="flex-1">
            <div className="pt-4">
              <h2 className="font-semibold">{strings.HeaderSettingsGeneral}</h2>
            </div>
            {toggleRow(strings.LabelSettingsStoreCoversWithItem, strings.LabelSettingsStoreCoversWithItemHelp, 'settings-store-cover-with-items', settings.storeCoverWithItem, (v) => updateKey('storeCoverWithItem', v), undefined, 'items-end')}
            {toggleRow(strings.LabelSettingsStoreMetadataWithItem, strings.LabelSettingsStoreMetadataWithItemHelp, 'settings-store-metadata-with-items', settings.storeMetadataWithItem, (v) => updateKey('storeMetadataWithItem', v))}
            {toggleRow(strings.LabelSettingsSortingIgnorePrefixes, strings.LabelSettingsSortingIgnorePrefixesHelp, 'settings-sorting-ignore-prefixes', settings.sortingIgnorePrefix, (v) => updateKey('sortingIgnorePrefix', v))}
            {settings.sortingIgnorePrefix && (
              <div className="w-72 ml-14 mb-2">
                <MultiSelect value={settings.sortingPrefixes} items={settings.sortingPrefixes} label={strings.LabelPrefixesToIgnore} disabled={savingPrefixes} onChange={sortingPrefixesUpdated} />
                <div className="flex justify-end py-1">
                  {hasPrefixesChanged && (
                    <Btn color="bg-success" loading={savingPrefixes} small onClick={() => void updateSortingPrefixes()}>
                      Save
                    </Btn>
                  )}
                </div>
              </div>
            )}

            <div className="pt-4">
              <h2 className="font-semibold">{strings.HeaderSettingsScanner}</h2>
            </div>
            {toggleRow(strings.LabelSettingsParseSubtitles, strings.LabelSettingsParseSubtitlesHelp, 'settings-parse-subtitles', settings.scannerParseSubtitle, (v) => updateKey('scannerParseSubtitle', v))}
            {toggleRow(strings.LabelSettingsFindCovers, strings.LabelSettingsFindCoversHelp, 'settings-find-covers', settings.scannerFindCovers, (v) => updateKey('scannerFindCovers', v), <div className="grow" />)}
            {settings.scannerFindCovers && (
              <div className="w-44 ml-14 mb-2">
                <Dropdown value={settings.scannerCoverProvider} small items={providers} label={strings.LabelCoverProvider} disabled={updating} onChange={(v) => updateKey('scannerCoverProvider', String(v))} />
              </div>
            )}
            {toggleRow(strings.LabelSettingsPreferMatchedMetadata, strings.LabelSettingsPreferMatchedMetadataHelp, 'settings-prefer-matched-metadata', settings.scannerPreferMatchedMetadata, (v) => updateKey('scannerPreferMatchedMetadata', v))}
            {toggleRow(strings.LabelSettingsEnableWatcher, strings.LabelSettingsEnableWatcherHelp, 'settings-disable-watcher', !settings.scannerDisableWatcher, (v) => updateKey('scannerDisableWatcher', !v))}

            <div className="pt-4">
              <h2 className="font-semibold">{strings.HeaderSettingsWebClient}</h2>
            </div>
            {toggleRow(strings.LabelSettingsChromecastSupport, null, 'settings-chromecast', settings.chromecastEnabled, (v) => updateKey('chromecastEnabled', v))}
            {toggleRow(strings.LabelSettingsAllowIframe, null, 'settings-allow-iframe', settings.allowIframe, (v) => updateKey('allowIframe', v), undefined, 'mb-2')}
          </div>

          <div className="flex-1">
            <div className="pt-4">
              <h2 className="font-semibold">{strings.HeaderSettingsDisplay}</h2>
            </div>
            <div className="flex items-center py-2">
              <ToggleSwitch labeledBy="settings-home-page-uses-bookshelf" value={settings.homeBookshelfView != Constants.BookshelfView.DETAIL} disabled={updating} onChange={(v) => updateKey('homeBookshelfView', bookshelfView(v))} />
              <HelpLabel id="settings-home-page-uses-bookshelf" label={strings.LabelSettingsHomePageBookshelfView} help={strings.LabelSettingsBookshelfViewHelp} />
            </div>
            <div className="flex items-center py-2">
              <ToggleSwitch labeledBy="settings-library-uses-bookshelf" value={settings.bookshelfView != Constants.BookshelfView.DETAIL} disabled={updating} onChange={(v) => updateKey('bookshelfView', bookshelfView(v))} />
              <HelpLabel id="settings-library-uses-bookshelf" label={strings.LabelSettingsLibraryBookshelfView} help={strings.LabelSettingsBookshelfViewHelp} />
            </div>

            <div className="grow py-2">
              <Dropdown label={strings.LabelSettingsDateFormat} value={settings.dateFormat} items={dateFormats} small className="max-w-72" onChange={(v) => updateKey('dateFormat', String(v))} />
              <p className="text-xs ml-1 text-white/60">
                {strings.LabelExample}: {formatJsDate(new Date(2014, 2, 25), settings.dateFormat)}
              </p>
            </div>
            <div className="grow py-2">
              <Dropdown label={strings.LabelSettingsTimeFormat} value={settings.timeFormat} items={timeFormats} small className="max-w-72" onChange={(v) => updateKey('timeFormat', String(v))} />
              <p className="text-xs ml-1 text-white/60">
                {strings.LabelExample}: {formatJsTime(new Date(2014, 2, 25, 17, 30, 0), settings.timeFormat)}
              </p>
            </div>
            <div className="py-2">
              <Dropdown label={strings.LabelLanguageDefaultServer} value={settings.language} items={languageCodeOptions} small className="max-w-72" onChange={(v) => updateKey('language', String(v))} />
            </div>

            <div className="pt-4">
              <h2 className="font-semibold">{strings.HeaderSettingsSecurity}</h2>
            </div>
            <div className="py-2">
              <MultiSelect value={settings.allowedOrigins} items={settings.allowedOrigins} label={strings.LabelCorsAllowed} className="max-w-72" onChange={updateCorsOrigins} />
            </div>
          </div>
        </div>
      </SettingsContent>

      <div className="h-0.5 bg-primary/30 w-full" />

      <div className="flex items-center py-4">
        <div className="grow" />
        <Btn color="bg-bg" small paddingX={4} className="mr-2 text-xs md:text-sm" loading={isPurgingCache} onClick={() => setShowConfirmPurgeCache(true)}>
          {strings.ButtonPurgeAllCache}
        </Btn>
        <Btn color="bg-bg" small paddingX={4} className="mr-2 text-xs md:text-sm" loading={isPurgingCache} onClick={purgeItemsCache}>
          {strings.ButtonPurgeItemsCache}
        </Btn>
      </div>

      <div className="flex items-center py-4">
        <div className="grow" />
        <p className="pr-2 text-sm text-yellow-400">
          {strings.MessageReportBugsAndContribute}{' '}
          <a className="underline" href="https://github.com/advplyr/audiobookshelf" target="_blank" rel="noreferrer">
            github
          </a>
        </p>
        <a href="https://github.com/advplyr/audiobookshelf" target="_blank" rel="noreferrer" aria-label="github" className="text-white hover:text-gray-200 hover:scale-150 hover:rotate-6 transform duration-500">
          <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" width="24" height="24" viewBox="0 0 24 24">
            <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
          </svg>
        </a>
        <p className="pl-4 pr-2 text-sm text-yellow-400">
          {strings.MessageJoinUsOn}{' '}
          <a className="underline" href="https://discord.gg/HQgCbd6E75" target="_blank" rel="noreferrer">
            discord
          </a>
        </p>
        <a href="https://discord.gg/HQgCbd6E75" target="_blank" rel="noreferrer" aria-label="discord" className="text-white hover:text-gray-200 hover:scale-150 hover:rotate-6 transform duration-500">
          <svg width="31" height="24" viewBox="0 0 71 55" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M60.1045 4.8978C55.5792 2.8214 50.7265 1.2916 45.6527 0.41542C45.5603 0.39851 45.468 0.440769 45.4204 0.525289C44.7963 1.6353 44.105 3.0834 43.6209 4.2216C38.1637 3.4046 32.7345 3.4046 27.3892 4.2216C26.905 3.0581 26.1886 1.6353 25.5617 0.525289C25.5141 0.443589 25.4218 0.40133 25.3294 0.41542C20.2584 1.2888 15.4057 2.8186 10.8776 4.8978C10.8384 4.9147 10.8048 4.9429 10.7825 4.9795C1.57795 18.7309 -0.943561 32.1443 0.293408 45.3914C0.299005 45.4562 0.335386 45.5182 0.385761 45.5576C6.45866 50.0174 12.3413 52.7249 18.1147 54.5195C18.2071 54.5477 18.305 54.5139 18.3638 54.4378C19.7295 52.5728 20.9469 50.6063 21.9907 48.5383C22.0523 48.4172 21.9935 48.2735 21.8676 48.2256C19.9366 47.4931 18.0979 46.6 16.3292 45.5858C16.1893 45.5041 16.1781 45.304 16.3068 45.2082C16.679 44.9293 17.0513 44.6391 17.4067 44.3461C17.471 44.2926 17.5606 44.2813 17.6362 44.3151C29.2558 49.6202 41.8354 49.6202 53.3179 44.3151C53.3935 44.2785 53.4831 44.2898 53.5502 44.3433C53.9057 44.6363 54.2779 44.9293 54.6529 45.2082C54.7816 45.304 54.7732 45.5041 54.6333 45.5858C52.8646 46.6197 51.0259 47.4931 49.0921 48.2228C48.9662 48.2707 48.9102 48.4172 48.9718 48.5383C50.038 50.6034 51.2554 52.5699 52.5959 54.435C52.6519 54.5139 52.7526 54.5477 52.845 54.5195C58.6464 52.7249 64.529 50.0174 70.6019 45.5576C70.6551 45.5182 70.6887 45.459 70.6943 45.3942C72.1747 30.0791 68.2147 16.7757 60.1968 4.9823C60.1772 4.9429 60.1437 4.9147 60.1045 4.8978ZM23.7259 37.3253C20.2276 37.3253 17.3451 34.1136 17.3451 30.1693C17.3451 26.225 20.1717 23.0133 23.7259 23.0133C27.308 23.0133 30.1626 26.2532 30.1066 30.1693C30.1066 34.1136 27.28 37.3253 23.7259 37.3253ZM47.3178 37.3253C43.8196 37.3253 40.9371 34.1136 40.9371 30.1693C40.9371 26.225 43.7636 23.0133 47.3178 23.0133C50.9 23.0133 53.7545 26.2532 53.6986 30.1693C53.6986 34.1136 50.9 37.3253 47.3178 37.3253Z"
              fill="#ffffff"
            />
          </svg>
        </a>
      </div>

      <div className="h-0.5 bg-primary/30 w-full" />

      {/* confirm cache purge dialog */}
      <PromptDialog open={showConfirmPurgeCache} onOpenChange={setShowConfirmPurgeCache} width={675} ariaLabel={strings.MessageImportantNotice}>
        <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300">
          <p className="text-error font-semibold">{strings.MessageImportantNotice}</p>
          {/* HTML from the i18n strings, as legacy `v-html`. */}
          <p className="my-8 text-center" dangerouslySetInnerHTML={{ __html: strings.MessageConfirmPurgeCache }} />
          <div className="flex px-1 items-center">
            <Btn color="bg-primary" onClick={() => setShowConfirmPurgeCache(false)}>
              {strings.ButtonNevermind}
            </Btn>
            <div className="grow" />
            <Btn
              color="bg-success"
              onClick={() => {
                setShowConfirmPurgeCache(false)
                void purge('/api/cache/purge', 'Failed to purge cache')
              }}
            >
              {strings.ButtonYes}
            </Btn>
          </div>
        </div>
      </PromptDialog>
    </div>
  )
}
